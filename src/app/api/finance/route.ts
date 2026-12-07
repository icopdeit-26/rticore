import { nextFinanceClose, type CloseState } from '@/lib/finance-close-policy';
import { operationEvent } from '@/lib/operations';
import { verifyFinancePayload } from '@/lib/finance-docking-bridge';
import { authorizeBoQ, type BoQIdentity } from '@/lib/boq-auth';
import { readBoundedJSON } from '@/lib/bounded-json';
import { TENANT } from '@/lib/sales-workflow';
import {
  erpReply, erpError, ERPError, erpAssert, erpId, erpText,
  erpOrigin, erpAtom, erpPositiveCents, erpDate, erpPeriod,
} from '@/lib/erp-core';
import {
  RTI_FINANCE_BRAND,
  RTI_FINANCE_MENUS,
  RTI_FINANCE_ROLES,
  FINANCIAL_CLOSING_17_CHECKLIST,
  ICOFR_15_AUTOMATED_CONTROLS,
  RTICORE_DOCKING_EVENT_TYPES,
  mapRTICoreRoleToFinanceRole,
  getFinanceRoleDefinition,
  canFinanceRoleAccessMenu,
  validateFinanceApprovalAuthority,
  validateDoubleEntryJournal,
  resolvePostingRule,
  allocatePSAK115TransactionPrice,
  computeContractRevenuePosition,
  computeProjectProfitabilityMetrics,
  reconcileFlexGuardLedger,
  calculateConfigurableTax,
  validateDockingEventEnvelope,
  type FinanceMenuId,
  type FinanceRoleId,
  type JournalType,
  type PostingRuleRecord,
  type TaxRuleConfig,
} from '@/lib/rti-finance-core';

export const dynamic = 'force-dynamic';

// Every POST action must pass a server-owned menu and operation permission.
const FINANCE_ACTION_POLICY: Record<string, readonly [FinanceMenuId, string]> = {
  request_finance_role: ['F25', 'admin'],
  approve_finance_role: ['F25', 'approveRole'],
  create_profit_center: ['F02', 'makeOrAdmin'],
  register_coa_hierarchy: ['F02', 'make'],
  register_exchange_rate: ['F02', 'make'],
  approve_exchange_rate: ['F02', 'approve'],
  create_posting_rule: ['F03', 'make'],
  approve_posting_rule: ['F03', 'approve'],
  create_dimensional_journal: ['F03', 'make'],
  approve_and_post_journal: ['F03', 'approve'],
  configure_docking: ['F25', 'globalAdmin'],
  register_integration_mapping: ['F25', 'docking'],
  ingest_docking_event: ['F25', 'docking'],
  retry_docking_event: ['F25', 'approve'],
  create_ar_adjustment: ['F04', 'make'],
  allocate_ar_payment: ['F04', 'make'],
  request_vendor_bank_change: ['F05', 'make'],
  approve_vendor_bank_change: ['F05', 'approve'],
  import_bank_statement: ['F08', 'make'],
  generate_cash_forecast: ['F07', 'make'],
  allocate_psak115_contract: ['F09', 'make'],
  approve_psak115_obligation: ['F09', 'approve'],
  recognize_psak115_revenue: ['F09', 'approve'],
  record_project_cost_entry: ['F10', 'make'],
  compute_project_snapshot: ['F10', 'make'],
  value_flexguard_event: ['F19', 'make'],
  create_enterprise_budget: ['F12', 'make'],
  consume_or_reserve_budget: ['F12', 'make'],
  submit_expense_claim: ['F14', 'make'],
  review_expense_claim: ['F14', 'approve'],
  create_payroll_batch: ['F15', 'make'],
  create_tax_rule: ['F16', 'make'],
  approve_tax_rule: ['F16', 'approve'],
  record_tax_transaction: ['F16', 'make'],
  register_fixed_asset: ['F17', 'make'],
  register_license_inventory: ['F18', 'make'],
  update_closing_cockpit: ['F20', 'approve'],
  reopen_closed_period: ['F20', 'approve'],
  record_intercompany_elimination: ['F22', 'make'],
  register_icofr_control: ['F23', 'make'],
  log_financial_exception: ['F23', 'make'],
  record_reconciliation: ['F08', 'make'],
  ai_financial_query: ['F24', 'read'],
};


async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

type FinanceEntity = { id: string; code: string; label: string; kind: string; active: number };

// Whole-entity access requires an approved direct legal-entity affiliation
// or an approved unrestricted Finance assignment. Department/business-unit
// assignments are deliberately not promoted to entity-wide access.
async function financeEntities(identity: BoQIdentity): Promise<FinanceEntity[]> {
  const rows = await identity.db.prepare(
    "SELECT u.id,u.code,u.label,u.kind,u.active FROM rticore_erp_org_units u WHERE u.tenant_id=? AND u.kind='legal_entity' AND u.active=1 AND (EXISTS(SELECT 1 FROM rticore_erp_staff_org s WHERE s.tenant_id=u.tenant_id AND s.unit_id=u.id AND lower(s.email)=? AND s.status='approved') OR EXISTS(SELECT 1 FROM rticore_finance_role_assignments a WHERE a.tenant_id=u.tenant_id AND a.legal_entity_id=u.id AND lower(a.email)=? AND a.status='approved' AND a.business_unit_id IS NULL AND a.department_id IS NULL)) ORDER BY u.code LIMIT 100"
  ).bind(TENANT, identity.email.toLowerCase(), identity.email.toLowerCase()).all<FinanceEntity>();
  return rows.results;
}
async function requireFinanceEntity(identity: BoQIdentity, entity: string): Promise<void> {
  erpAssert((await financeEntities(identity)).some(u => u.id === entity), 'Akses legal entity Finance tidak diizinkan', 403);
}

async function resolveEffectiveFinanceRole(
  identity: BoQIdentity,
  legalEntityId: string | null,
): Promise<{ financeRole: FinanceRoleId; customLimitCents?: number }> {
  // Check if user has an approved role assignment in rticore_finance_role_assignments
  if (legalEntityId) {
    const assigned = await identity.db
      .prepare(
        "SELECT finance_role, approval_limit_cents FROM rticore_finance_role_assignments WHERE tenant_id=? AND lower(email)=? AND legal_entity_id=? AND status='approved' AND business_unit_id IS NULL AND department_id IS NULL ORDER BY approval_limit_cents DESC, id LIMIT 1",
      )
      .bind(TENANT, identity.email.toLowerCase(), legalEntityId)
      .first<{ finance_role: FinanceRoleId; approval_limit_cents: number }>();
    if (assigned) {
      return { financeRole: assigned.finance_role, customLimitCents: Math.min(Number(assigned.approval_limit_cents),getFinanceRoleDefinition(assigned.finance_role).defaultLimitCents) };
    }
  }
  return { financeRole: mapRTICoreRoleToFinanceRole(identity.role) };
}

export async function GET(req: Request) {
  const a = await authorizeBoQ(req);
  if (!a.ok) return a.response;
  if (req.headers.has('x-finance-role')) return erpReply({ success: false, message: 'Role Finance harus berasal dari penugasan server.' }, 403);
  // Native public hosting remains fail-closed until entity and action scope is certified.
  if (typeof process !== 'undefined' && process.env.RTICORE_RUNTIME === 'hostinger')
    return erpReply({ success: false, message: 'Finance production scope certification pending.' }, 503);
  const { db, email, role } = a.identity;

  try {
    const url = new URL(req.url);
    const menu = (url.searchParams.get('menu') || 'F01') as FinanceMenuId;
    const requestedEntity = url.searchParams.get('legal_entity_id');
    const period = url.searchParams.get('period') || new Date().toISOString().slice(0, 7);

    // A role preview may not become a real Finance authorization.
    erpAssert(!a.identity.rolePreview, 'Role preview tidak diizinkan untuk akses Finance', 403);
    const entities = await financeEntities(a.identity);
    erpAssert(entities.length > 0, 'Belum ada penugasan legal entity Finance yang disetujui', 403);
    if (requestedEntity !== null) {
      erpAssert(entities.some(u => u.id === requestedEntity), 'Akses legal entity Finance tidak diizinkan', 403);
    }
    const legalEntityId = requestedEntity || entities[0].id;
    const { financeRole, customLimitCents } = await resolveEffectiveFinanceRole(
      a.identity,
      legalEntityId,
    );
    const roleDef = getFinanceRoleDefinition(financeRole);

    if (!RTI_FINANCE_MENUS.some(m => m.id === menu)) {
      throw new ERPError(`Menu RTI Finance '${menu}' tidak valid`, 422);
    }
    if (!canFinanceRoleAccessMenu(financeRole, menu)) {
      throw new ERPError(`Akses ke menu ${menu} ditolak untuk role ${roleDef.label}`, 403);
    }

    const permits = (...menus: FinanceMenuId[]) => menus.some(m => canFinanceRoleAccessMenu(financeRole, m));
    const otherConsolidationEntities: string[] = [];
    if (permits('F22')) {
      for (const entity of entities) {
        if (entity.id !== legalEntityId && canFinanceRoleAccessMenu((await resolveEffectiveFinanceRole(a.identity, entity.id)).financeRole, 'F22')) otherConsolidationEntities.push(entity.id);
      }
    }
    // Core counts & financial aggregations for the selected legal entity
    const [
      accounts,
      coaHierarchy,
      periods,
      journals,
      postingRules,
      profitCenters,
      fxRates,
      arInvoices,
      arPayments,
      arAdjustments,
      apInvoices,
      apExtensions,
      vendorBanks,
      treasuryAccounts,
      treasuryPayments,
      bankStatements,
      cashForecasts,
      obligations,
      revenueSchedules,
      projects,
      projectCosts,
      projectSnapshots,
      flexguardWallets,
      flexguardValuations,
      budgets,
      fpaScenarios,
      expenseClaims,
      payrollBatches,
      taxRules,
      taxTransactions,
      fixedAssets,
      licenses,
      periodControls,
      eliminations,
      icofrControls,
      exceptions,
      dockingConnections,
      integrationMappings,
      integrationEvents,
      reconciliations,
      roleAssignments,
    ] = await Promise.all([
      legalEntityId
        ? db.prepare('SELECT id, code, name, category, active FROM rticore_gl_accounts WHERE tenant_id=? AND legal_entity_id=? ORDER BY code LIMIT 300').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_coa_hierarchy WHERE tenant_id=? AND legal_entity_id=? LIMIT 300').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT id, period, status FROM rticore_gl_periods WHERE tenant_id=? AND legal_entity_id=? ORDER BY period DESC LIMIT 60').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare("SELECT j.id, j.period_id, j.memo, j.source_type, j.source_key, j.status, j.version, j.created_by, j.reviewed_by, j.posted_by, j.created_at, coalesce((SELECT sum(l.debit_cents) FROM rticore_gl_lines l WHERE l.tenant_id=j.tenant_id AND l.journal_id=j.id),0) AS debit_cents, coalesce((SELECT sum(l.credit_cents) FROM rticore_gl_lines l WHERE l.tenant_id=j.tenant_id AND l.journal_id=j.id),0) AS credit_cents FROM rticore_gl_journals j WHERE j.tenant_id=? AND j.legal_entity_id=? ORDER BY j.created_at DESC LIMIT 200").bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_posting_rules WHERE tenant_id=? AND legal_entity_id=? ORDER BY rule_code LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_profit_centers WHERE tenant_id=? AND legal_entity_id=? ORDER BY code LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      db.prepare('SELECT * FROM rticore_finance_exchange_rates WHERE tenant_id=? ORDER BY effective_date DESC LIMIT 100').bind(TENANT).all(),
      db.prepare('SELECT i.*, p.title AS project_title, a.legal_name AS customer_name FROM rticore_billing_invoices i JOIN rticore_delivery_projects p ON p.id=i.project_id AND p.tenant_id=i.tenant_id JOIN rticore_sales_accounts a ON a.id=p.customer_id AND a.tenant_id=p.tenant_id JOIN rticore_erp_project_scopes sc ON sc.project_id=p.id AND sc.tenant_id=p.tenant_id WHERE i.tenant_id=? AND sc.legal_entity_id=? AND sc.status=\'approved\' ORDER BY i.created_at DESC LIMIT 150').bind(TENANT, legalEntityId).all(),
      db.prepare('SELECT b.* FROM rticore_billing_payments b JOIN rticore_billing_invoices i ON i.id=b.invoice_id AND i.tenant_id=b.tenant_id JOIN rticore_erp_project_scopes sc ON sc.project_id=i.project_id AND sc.tenant_id=i.tenant_id WHERE b.tenant_id=? AND sc.legal_entity_id=? AND sc.status=\'approved\' ORDER BY b.created_at DESC LIMIT 150').bind(TENANT, legalEntityId).all(),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_ar_adjustments WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      db.prepare('SELECT i.*, v.legal_name AS vendor_name, p.po_number FROM rticore_ap_supplier_invoices i JOIN rticore_vendors v ON v.id=i.vendor_id AND v.tenant_id=i.tenant_id JOIN rticore_purchase_orders p ON p.id=i.po_id AND p.tenant_id=i.tenant_id JOIN rticore_erp_opportunity_scopes sc ON sc.opportunity_id=p.opportunity_id AND sc.tenant_id=p.tenant_id WHERE i.tenant_id=? AND sc.legal_entity_id=? AND sc.status=\'approved\' ORDER BY i.created_at DESC LIMIT 150').bind(TENANT, legalEntityId).all(),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_ap_extensions WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      db.prepare("SELECT b.id,b.vendor_id,b.bank_name,b.account_holder_name,b.masked_account_number,b.currency,b.status,b.version,b.created_at,b.approved_at,v.legal_name AS vendor_name FROM rticore_finance_vendor_bank_accounts b JOIN rticore_finance_vendor_bank_scopes sc ON sc.tenant_id=b.tenant_id AND sc.bank_account_id=b.id JOIN rticore_purchase_orders p ON p.tenant_id=sc.tenant_id AND p.id=sc.purchase_order_id AND p.vendor_id=b.vendor_id JOIN rticore_erp_opportunity_scopes os ON os.tenant_id=p.tenant_id AND os.opportunity_id=p.opportunity_id JOIN rticore_vendors v ON v.tenant_id=b.tenant_id AND v.id=b.vendor_id WHERE b.tenant_id=? AND sc.legal_entity_id=? AND os.legal_entity_id=sc.legal_entity_id AND os.status='approved' AND p.status='approved' ORDER BY b.created_at DESC LIMIT 150").bind(TENANT,legalEntityId).all(),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_treasury_accounts WHERE tenant_id=? AND legal_entity_id=? LIMIT 100').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_treasury_payments WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_bank_statements WHERE tenant_id=? AND legal_entity_id=? ORDER BY period_end DESC LIMIT 100').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_cash_forecasts WHERE tenant_id=? AND legal_entity_id=? ORDER BY bucket_start ASC LIMIT 60').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_performance_obligations WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_revenue_schedules WHERE tenant_id=? AND legal_entity_id=? ORDER BY period_code DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      db.prepare('SELECT p.*, a.legal_name AS customer_name FROM rticore_delivery_projects p JOIN rticore_sales_accounts a ON a.id=p.customer_id AND a.tenant_id=p.tenant_id JOIN rticore_erp_project_scopes sc ON sc.project_id=p.id AND sc.tenant_id=p.tenant_id WHERE p.tenant_id=? AND sc.legal_entity_id=? AND sc.status=\'approved\' ORDER BY p.created_at DESC LIMIT 100').bind(TENANT, legalEntityId).all(),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_project_cost_ledger WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 200').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_project_snapshots WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 100').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      db.prepare('SELECT w.*, a.legal_name AS customer_name FROM rticore_flexguard_wallets w JOIN rticore_sales_accounts a ON a.id=w.customer_id AND a.tenant_id=w.tenant_id JOIN rticore_service_contracts c ON c.id=w.contract_id AND c.tenant_id=w.tenant_id JOIN rticore_erp_project_scopes sc ON sc.project_id=c.project_id AND sc.tenant_id=c.tenant_id WHERE w.tenant_id=? AND sc.legal_entity_id=? AND sc.status=\'approved\' ORDER BY w.created_at DESC LIMIT 100').bind(TENANT, legalEntityId).all(),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_flexguard_valuations WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_budgets WHERE tenant_id=? AND legal_entity_id=? ORDER BY period_code DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_fpa_scenarios WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 50').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_expense_claims WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_payroll_batches WHERE tenant_id=? AND legal_entity_id=? ORDER BY period_code DESC LIMIT 100').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_tax_rules WHERE tenant_id=? AND legal_entity_id=? ORDER BY tax_code LIMIT 100').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_tax_transactions WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_fixed_assets WHERE tenant_id=? AND legal_entity_id=? ORDER BY acquisition_date DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_license_inventory WHERE tenant_id=? AND legal_entity_id=? ORDER BY renewal_date ASC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_period_controls WHERE tenant_id=? AND legal_entity_id=? ORDER BY period_code DESC LIMIT 60').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      otherConsolidationEntities.length
        ? db.prepare("SELECT * FROM rticore_finance_intercompany_eliminations WHERE tenant_id=? AND ((source_entity_id=? AND counterparty_entity_id IN ("+otherConsolidationEntities.map(()=>'?').join(',')+")) OR (counterparty_entity_id=? AND source_entity_id IN ("+otherConsolidationEntities.map(()=>'?').join(',')+"))) ORDER BY period_code DESC LIMIT 100").bind(TENANT, legalEntityId, ...otherConsolidationEntities, legalEntityId, ...otherConsolidationEntities).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_icofr_controls WHERE tenant_id=? AND legal_entity_id=? ORDER BY control_code LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_exceptions WHERE tenant_id=? AND legal_entity_id=? ORDER BY detected_at DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      Promise.resolve({ results: [] as Record<string,unknown>[] }) /* tenant-wide connection settings require separate authorization */,
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_integration_mappings WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 200').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_integration_events WHERE tenant_id=? AND legal_entity_id=? ORDER BY event_timestamp DESC LIMIT 200').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_reconciliations WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
      legalEntityId
        ? db.prepare('SELECT * FROM rticore_finance_role_assignments WHERE tenant_id=? AND legal_entity_id=? ORDER BY created_at DESC LIMIT 150').bind(TENANT, legalEntityId).all()
        : Promise.resolve({ results: [] }),
    ]);

    // Compute real-time Trial Balance from posted journals only
    const trialBalanceRows = legalEntityId
      ? await db
          .prepare(
            "SELECT a.id, a.code, a.name, a.category, coalesce(sum(CASE WHEN j.status='posted' THEN l.debit_cents ELSE 0 END),0) AS total_debit_cents, coalesce(sum(CASE WHEN j.status='posted' THEN l.credit_cents ELSE 0 END),0) AS total_credit_cents FROM rticore_gl_accounts a LEFT JOIN rticore_gl_lines l ON l.tenant_id=a.tenant_id AND l.account_id=a.id LEFT JOIN rticore_gl_journals j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id AND j.legal_entity_id=a.legal_entity_id WHERE a.tenant_id=? AND a.legal_entity_id=? GROUP BY a.id, a.code, a.name, a.category ORDER BY a.code",
          )
          .bind(TENANT, legalEntityId)
          .all<{ id: string; code: string; name: string; category: string; total_debit_cents: number; total_credit_cents: number }>()
      : { results: [] };

    let tbDebitCents = 0;
    let tbCreditCents = 0;
    let revenueCents = 0;
    let expenseCents = 0;
    let assetCents = 0;
    let liabilityCents = 0;
    let equityCents = 0;

    for (const row of trialBalanceRows.results) {
      const d = Number(row.total_debit_cents || 0);
      const c = Number(row.total_credit_cents || 0);
      tbDebitCents += d;
      tbCreditCents += c;
      if (row.category === 'revenue') revenueCents += (c - d);
      else if (row.category === 'expense') expenseCents += (d - c);
      else if (row.category === 'asset') assetCents += (d - c);
      else if (row.category === 'liability') liabilityCents += (c - d);
      else if (row.category === 'equity') equityCents += (c - d);
    }

    const arBilledCents = (arInvoices.results as Array<{ status: string; amount_cents: number; vat_cents: number }>)
      .filter(i => i.status === 'approved')
      .reduce((acc, i) => acc + Number(i.amount_cents || 0) + Number(i.vat_cents || 0), 0);
    const arCollectedCents = (arPayments.results as Array<{ status: string; amount_cents: number }>)
      .filter(p => p.status === 'approved')
      .reduce((acc, p) => acc + Number(p.amount_cents || 0), 0);
    const arOutstandingCents = Math.max(0, arBilledCents - arCollectedCents);

    const apApprovedCents = (apInvoices.results as Array<{ status: string; amount_cents: number }>)
      .filter(i => i.status === 'approved')
      .reduce((acc, i) => acc + Number(i.amount_cents || 0), 0);
    const apSettledCents = (treasuryPayments.results as Array<{ status: string; amount_cents: number }>)
      .filter(p => p.status === 'settled')
      .reduce((acc, p) => acc + Number(p.amount_cents || 0), 0);
    const apOutstandingCents = Math.max(0, apApprovedCents - apSettledCents);

    return erpReply({
      success: true,
      brand: RTI_FINANCE_BRAND,
      identity: {
        email,
        rticoreRole: role,
        financeRole,
        financeRoleLabel: roleDef.label,
        approvalLimitCents: customLimitCents !== undefined ? customLimitCents : roleDef.defaultLimitCents,
        canMake: roleDef.canMake,
        canCheck: roleDef.canCheck,
        canApprove: roleDef.canApprove,
        canPost: roleDef.canPost,
        allowedMenus: roleDef.allowedMenus,
      },
      menu,
      period,
      legalEntityId,
      legalEntities: entities,
      catalogs: {
        menus: RTI_FINANCE_MENUS,
        roles: RTI_FINANCE_ROLES,
        closingChecklist: FINANCIAL_CLOSING_17_CHECKLIST,
        icofrAutomatedControls: ICOFR_15_AUTOMATED_CONTROLS,
        dockingEventTypes: RTICORE_DOCKING_EVENT_TYPES,
      },
      kpis: {
        trialBalanceDebitCents: permits('F03', 'F21') ? tbDebitCents : null,
        trialBalanceCreditCents: permits('F03', 'F21') ? tbCreditCents : null,
        trialBalanceBalanced: permits('F03', 'F21') ? tbDebitCents === tbCreditCents : null,
        glRevenueCents: permits('F21') ? revenueCents : null,
        glExpenseCents: permits('F21') ? expenseCents : null,
        glNetIncomeCents: permits('F21') ? revenueCents - expenseCents : null,
        glAssetCents: permits('F21') ? assetCents : null,
        glLiabilityCents: permits('F21') ? liabilityCents : null,
        glEquityCents: permits('F21') ? equityCents : null,
        arBilledCents: permits('F04', 'F06') ? arBilledCents : null,
        arCollectedCents: permits('F04') ? arCollectedCents : null,
        arOutstandingCents: permits('F04') ? arOutstandingCents : null,
        apApprovedCents: permits('F05') ? apApprovedCents : null,
        apSettledCents: permits('F05', 'F07') ? apSettledCents : null,
        apOutstandingCents: permits('F05') ? apOutstandingCents : null,
        openExceptionsCount: permits('F23') ? (exceptions.results as Array<{ status: string }>).filter(x => x.status !== 'resolved').length : null,
        failedEventsCount: permits('F25') ? (integrationEvents.results as Array<{ status: string }>).filter(x => x.status === 'failed' || x.status === 'dead_letter').length : null,
      },
      data: {
        accounts: permits('F02', 'F03', 'F21') ? accounts.results : [],
        coaHierarchy: permits('F02', 'F03') ? coaHierarchy.results : [],
        trialBalance: permits('F03', 'F21') ? trialBalanceRows.results : [],
        periods: permits('F03', 'F20') ? periods.results : [],
        journals: permits('F03') ? journals.results : [],
        postingRules: permits('F03') ? postingRules.results : [],
        profitCenters: permits('F02') ? profitCenters.results : [],
        fxRates: permits('F02') ? fxRates.results : [],
        arInvoices: permits('F04', 'F06') ? arInvoices.results : [],
        arPayments: permits('F04') ? arPayments.results : [],
        arAdjustments: permits('F04') ? arAdjustments.results : [],
        apInvoices: permits('F05', 'F11') ? apInvoices.results : [],
        apExtensions: permits('F05') ? apExtensions.results : [],
        vendorBanks: permits('F05') ? vendorBanks.results : [],
        treasuryAccounts: permits('F07') ? treasuryAccounts.results : [],
        treasuryPayments: permits('F07') ? treasuryPayments.results : [],
        bankStatements: permits('F08') ? bankStatements.results : [],
        cashForecasts: permits('F07', 'F13') ? cashForecasts.results : [],
        obligations: permits('F09') ? obligations.results : [],
        revenueSchedules: permits('F09') ? revenueSchedules.results : [],
        projects: permits('F10') ? projects.results : [],
        projectCosts: permits('F10') ? projectCosts.results : [],
        projectSnapshots: permits('F10') ? projectSnapshots.results : [],
        flexguardWallets: permits('F19') ? flexguardWallets.results : [],
        flexguardValuations: permits('F19') ? flexguardValuations.results : [],
        budgets: permits('F12') ? budgets.results : [],
        fpaScenarios: permits('F13') ? fpaScenarios.results : [],
        expenseClaims: permits('F14') ? expenseClaims.results : [],
        payrollBatches: permits('F15') ? payrollBatches.results : [],
        taxRules: permits('F16') ? taxRules.results : [],
        taxTransactions: permits('F16') ? taxTransactions.results : [],
        fixedAssets: permits('F17') ? fixedAssets.results : [],
        licenses: permits('F18') ? licenses.results : [],
        periodControls: permits('F20') ? periodControls.results : [],
        eliminations: permits('F22') ? eliminations.results : [],
        icofrControls: permits('F23') ? icofrControls.results : [],
        exceptions: permits('F23') ? exceptions.results : [],
        dockingConnections: permits('F25') ? dockingConnections.results : [],
        integrationMappings: permits('F25') ? integrationMappings.results : [],
        integrationEvents: permits('F25') ? integrationEvents.results : [],
        reconciliations: permits('F08', 'F20', 'F23') ? reconciliations.results : [],
        roleAssignments: permits('F25') ? roleAssignments.results : [],
      },
    });
  } catch (e) {
    return erpError(e);
  }
}

export async function POST(req: Request) {
  const a = await authorizeBoQ(req);
  if (!a.ok) return a.response;
  if (req.headers.has('x-finance-role')) return erpReply({ success: false, message: 'Role Finance harus berasal dari penugasan server.' }, 403);
  // Native public hosting remains fail-closed until entity and action scope is certified.
  if (typeof process !== 'undefined' && process.env.RTICORE_RUNTIME === 'hostinger')
    return erpReply({ success: false, message: 'Finance production scope certification pending.' }, 503);
  const { db, email } = a.identity;

  try {
    erpOrigin(req);
    erpAssert(!a.identity.rolePreview, 'Role preview tidak diizinkan untuk transaksi Finance', 403);
    const v = (await readBoundedJSON(req, 32000)) as Record<string, unknown>;
    const action = String(v.action || '');
    let legalEntityId = typeof v.legal_entity_id === 'string' ? v.legal_entity_id : null;
    if (legalEntityId !== null) await requireFinanceEntity(a.identity, legalEntityId);

    // Fixed server-side resource queries: never interpolate a caller-supplied table or field.
    // Bind the effective role to the authoritative target, not to a supplied entity ID.
    const references: Record<string, readonly [string, string][]> = {
      approve_vendor_bank_change: [['id',"SELECT sc.legal_entity_id FROM rticore_finance_vendor_bank_scopes sc JOIN rticore_finance_vendor_bank_accounts b ON b.tenant_id=sc.tenant_id AND b.id=sc.bank_account_id JOIN rticore_purchase_orders p ON p.tenant_id=sc.tenant_id AND p.id=sc.purchase_order_id AND p.vendor_id=b.vendor_id JOIN rticore_erp_opportunity_scopes os ON os.tenant_id=p.tenant_id AND os.opportunity_id=p.opportunity_id WHERE sc.tenant_id=? AND sc.bank_account_id=? AND os.legal_entity_id=sc.legal_entity_id AND os.status='approved' AND p.status='approved'"]],
      approve_finance_role: [['id','SELECT legal_entity_id FROM rticore_finance_role_assignments WHERE tenant_id=? AND id=?']],
      approve_posting_rule: [['id','SELECT legal_entity_id FROM rticore_finance_posting_rules WHERE tenant_id=? AND id=?']],
      approve_and_post_journal: [['journal_id','SELECT legal_entity_id FROM rticore_gl_journals WHERE tenant_id=? AND id=?']],
      register_coa_hierarchy: [['account_id','SELECT legal_entity_id FROM rticore_gl_accounts WHERE tenant_id=? AND id=?'],['parent_account_id','SELECT legal_entity_id FROM rticore_gl_accounts WHERE tenant_id=? AND id=?']],
      create_posting_rule: [['debit_account_id','SELECT legal_entity_id FROM rticore_gl_accounts WHERE tenant_id=? AND id=?'],['credit_account_id','SELECT legal_entity_id FROM rticore_gl_accounts WHERE tenant_id=? AND id=?']],
      approve_psak115_obligation: [['id','SELECT legal_entity_id FROM rticore_finance_performance_obligations WHERE tenant_id=? AND id=?']],
      recognize_psak115_revenue: [['obligation_id','SELECT legal_entity_id FROM rticore_finance_performance_obligations WHERE tenant_id=? AND id=?']],
      consume_or_reserve_budget: [['budget_id','SELECT legal_entity_id FROM rticore_finance_budgets WHERE tenant_id=? AND id=?']],
      review_expense_claim: [['id','SELECT legal_entity_id FROM rticore_finance_expense_claims WHERE tenant_id=? AND id=?']],
      approve_tax_rule: [['id','SELECT legal_entity_id FROM rticore_finance_tax_rules WHERE tenant_id=? AND id=?']],
      record_tax_transaction: [['tax_rule_id','SELECT legal_entity_id FROM rticore_finance_tax_rules WHERE tenant_id=? AND id=?']],
      retry_docking_event: [['event_id','SELECT legal_entity_id FROM rticore_finance_integration_events WHERE tenant_id=? AND id=?']],
      update_closing_cockpit: [['period_id','SELECT legal_entity_id FROM rticore_gl_periods WHERE tenant_id=? AND id=?']],
      reopen_closed_period: [['period_id','SELECT legal_entity_id FROM rticore_gl_periods WHERE tenant_id=? AND id=?']],
      import_bank_statement: [['bank_account_id','SELECT legal_entity_id FROM rticore_treasury_accounts WHERE tenant_id=? AND id=?']],
      allocate_ar_payment: [
        ['payment_id',"SELECT sc.legal_entity_id FROM rticore_billing_payments b JOIN rticore_billing_invoices i ON i.id=b.invoice_id AND i.tenant_id=b.tenant_id JOIN rticore_erp_project_scopes sc ON sc.project_id=i.project_id AND sc.tenant_id=i.tenant_id WHERE b.tenant_id=? AND b.id=? AND sc.status='approved'"],
        ['invoice_id',"SELECT sc.legal_entity_id FROM rticore_billing_invoices i JOIN rticore_erp_project_scopes sc ON sc.project_id=i.project_id AND sc.tenant_id=i.tenant_id WHERE i.tenant_id=? AND i.id=? AND sc.status='approved'"],
      ],
      allocate_psak115_contract: [
        ['project_id',"SELECT legal_entity_id FROM rticore_erp_project_scopes WHERE tenant_id=? AND project_id=? AND status='approved'"],
        ['contract_id',"SELECT sc.legal_entity_id FROM rticore_service_contracts c JOIN rticore_erp_project_scopes sc ON sc.project_id=c.project_id AND sc.tenant_id=c.tenant_id WHERE c.tenant_id=? AND c.id=? AND sc.status='approved'"],
      ],
      record_project_cost_entry: [['project_id',"SELECT legal_entity_id FROM rticore_erp_project_scopes WHERE tenant_id=? AND project_id=? AND status='approved'"]],
      compute_project_snapshot: [['project_id',"SELECT legal_entity_id FROM rticore_erp_project_scopes WHERE tenant_id=? AND project_id=? AND status='approved'"]],
      value_flexguard_event: [['wallet_id',"SELECT sc.legal_entity_id FROM rticore_flexguard_wallets w JOIN rticore_service_contracts c ON c.id=w.contract_id AND c.tenant_id=w.tenant_id JOIN rticore_erp_project_scopes sc ON sc.project_id=c.project_id AND sc.tenant_id=c.tenant_id WHERE w.tenant_id=? AND w.id=? AND sc.status='approved'"]],
      create_enterprise_budget: [['account_id','SELECT legal_entity_id FROM rticore_gl_accounts WHERE tenant_id=? AND id=?']],
      create_tax_rule: [['tax_account_id','SELECT legal_entity_id FROM rticore_gl_accounts WHERE tenant_id=? AND id=?']],
      create_ar_adjustment: [['invoice_id',"SELECT sc.legal_entity_id FROM rticore_billing_invoices i JOIN rticore_erp_project_scopes sc ON sc.project_id=i.project_id AND sc.tenant_id=i.tenant_id WHERE i.tenant_id=? AND i.id=? AND sc.status='approved'"]],
    };
    for (const [field, sql] of Object.hasOwn(references, action) ? references[action] : []) {
      if (!erpId(v[field])) continue; // existing action validation handles malformed inputs
      const target = await db.prepare(sql).bind(TENANT, v[field] as string).first<{legal_entity_id:string}>();
      erpAssert(target, 'Referensi Finance tidak ditemukan atau belum memiliki scope yang disetujui', 409);
      await requireFinanceEntity(a.identity, target.legal_entity_id);
      erpAssert(legalEntityId === null || legalEntityId === target.legal_entity_id, 'Referensi transaksi berasal dari legal entity berbeda', 403);
      legalEntityId = target.legal_entity_id;
    }
    if (action === 'record_intercompany_elimination' && erpId(v.source_entity_id) && erpId(v.counterparty_entity_id)) {
      for (const entity of [v.source_entity_id, v.counterparty_entity_id]) {
        await requireFinanceEntity(a.identity, entity);
        const effective = await resolveEffectiveFinanceRole(a.identity, entity);
        erpAssert(canFinanceRoleAccessMenu(effective.financeRole, 'F22') && getFinanceRoleDefinition(effective.financeRole).canMake, 'Akses maker konsolidasi untuk kedua legal entity diperlukan', 403);
      }
    }
    if (action === 'record_intercompany_elimination' && erpId(v.source_entity_id)) {
      erpAssert(legalEntityId === null || legalEntityId === v.source_entity_id, 'Legal entity sumber tidak sesuai', 403);
      legalEntityId = v.source_entity_id;
    }
    // Tenant-wide actions still require an approved entity and an authenticated role.
    if (legalEntityId === null && ['register_exchange_rate','approve_exchange_rate','configure_docking','ai_financial_query'].includes(action)) {
      const entities = await financeEntities(a.identity);
      if (entities.length === 1) legalEntityId = entities[0].id;
    }
    const { financeRole, customLimitCents } = await resolveEffectiveFinanceRole(
      a.identity,
      legalEntityId,
    );
    const roleDef = getFinanceRoleDefinition(financeRole);
    const actionPolicy = Object.hasOwn(FINANCE_ACTION_POLICY, action) ? FINANCE_ACTION_POLICY[action] : undefined;
    erpAssert(actionPolicy, 'Action Finance tidak dikenal', 422);
    const [requiredMenu, operation] = actionPolicy;
    erpAssert(legalEntityId, 'Legal entity Finance wajib dipilih atau diturunkan dari referensi transaksi', 403);
    await requireFinanceEntity(a.identity, legalEntityId);
    erpAssert(canFinanceRoleAccessMenu(financeRole, requiredMenu) ||
      (operation === 'approveRole' && financeRole === 'financial_controller') ||
      (operation === 'admin' && financeRole === 'financial_controller'),
      'Akses action Finance ditolak', 403);
    const permitted = operation === 'read' ||
      (operation === 'make' && roleDef.canMake) ||
      (operation === 'approve' && roleDef.canApprove && roleDef.canCheck) ||
      (operation === 'makeOrAdmin' && (roleDef.canMake || financeRole === 'super_admin')) ||
      (operation === 'admin' && ['super_admin','cfo','financial_controller'].includes(financeRole)) ||
      (operation === 'approveRole' && ['cfo','financial_controller'].includes(financeRole)) ||
      (operation === 'docking' && ['super_admin','cfo'].includes(financeRole)) ||
      (operation === 'globalAdmin' && a.identity.role === 'admin' && financeRole === 'super_admin');
    erpAssert(permitted, 'Kewenangan action Finance ditolak', 403);

    // =========================================================================
    // WP01: RBAC ROLE ASSIGNMENT & MASTER DATA (F02, F25)
    // =========================================================================
    if (action === 'request_finance_role') {
      erpAssert(legalEntityId, 'Legal entity wajib ditentukan');
      await requireFinanceEntity(a.identity, legalEntityId);
      erpAssert(
        ['super_admin', 'cfo', 'financial_controller'].includes(financeRole),
        'Hanya Super Admin, CFO atau Controller yang dapat mengajukan assignment role keuangan',
        403,
      );
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpText(v.target_email, 5, 160) &&
          RTI_FINANCE_ROLES.some(r => r.id === v.target_role) &&
          Number.isSafeInteger(v.approval_limit_cents) &&
          Number(v.approval_limit_cents) >= 0,
        'Data pengajuan role keuangan tidak valid',
      );
      const targetDef = getFinanceRoleDefinition(v.target_role as FinanceRoleId);
      erpAssert(Number(v.approval_limit_cents)<=targetDef.defaultLimitCents,'Approval limit melebihi kebijakan role',422);
      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_role_assignments(id,tenant_id,email,finance_role,legal_entity_id,business_unit_id,department_id,approval_limit_cents,can_make,can_check,can_approve,can_post,requested_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              String(v.target_email).trim().toLowerCase(),
              targetDef.id,
              v.legal_entity_id as string,
              (v.business_unit_id as string) || null,
              (v.department_id as string) || null,
              targetDef.canApprove ? Number(v.approval_limit_cents) : 0,
              targetDef.canMake ? 1 : 0,
              targetDef.canCheck ? 1 : 0,
              targetDef.canApprove ? 1 : 0,
              targetDef.canPost ? 1 : 0,
              email,
            ),
        ],
        'rti_finance',
        id,
        'FIN_ROLE_REQUEST',
        { target_email: v.target_email, target_role: targetDef.id },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'approve_finance_role') {
      erpAssert(erpId(v.id) && erpText(v.review_notes, 12, 800), 'ID assignment dan catatan review wajib (min 12 karakter)');
      const row = await db
        .prepare('SELECT id, email, requested_by, status, version, legal_entity_id FROM rticore_finance_role_assignments WHERE tenant_id=? AND id=?')
        .bind(TENANT, v.id as string)
        .first<{ id: string; email: string; requested_by: string; status: string; version: number; legal_entity_id: string }>();
      erpAssert(row && row.status === 'pending', 'Assignment role tidak ditemukan atau sudah diproses', 409);
      // Resolve authority against the target assignment's entity, not a client-selected entity.
      await requireFinanceEntity(a.identity, row.legal_entity_id);
      const reviewer = await resolveEffectiveFinanceRole(a.identity, row.legal_entity_id);
      erpAssert(['cfo', 'financial_controller'].includes(reviewer.financeRole),
        'Hanya CFO atau Financial Controller yang dapat menyetujui assignment role keuangan', 403);

      erpAssert(
        row.requested_by.toLowerCase() !== email.toLowerCase() && row.email.toLowerCase() !== email.toLowerCase(),
        'Segregation of Duties: Pemohon atau pemilik role dilarang menyetujui role sendiri',
        403,
      );
      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_finance_role_assignments WHERE tenant_id=? AND id=? AND status='pending')",
        [TENANT, row.id],
        [
          db
            .prepare(
              "UPDATE rticore_finance_role_assignments SET status=?, version=version+1, reviewed_by=?, review_notes=?, reviewed_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=?",
            )
            .bind(v.approve === false ? 'revoked' : 'approved', email, v.review_notes as string, TENANT, row.id),
        ],
        'rti_finance',
        row.id,
        'FIN_ROLE_REVIEW',
        { approved: v.approve !== false },
      );
      return erpReply({ success: true });
    }

    if (action === 'create_profit_center') {
      erpAssert(roleDef.canMake || financeRole === 'super_admin', 'Role tidak memiliki izin membuat Profit/Cost Center', 403);
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpText(v.code, 2, 40) &&
          erpText(v.name, 3, 160) &&
          ['profit_center', 'cost_center', 'investment_center'].includes(String(v.center_kind)),
        'Parameter Profit/Cost Center tidak valid',
      );
      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_profit_centers(id,tenant_id,legal_entity_id,business_unit_id,code,name,center_kind,manager_email,created_by) VALUES(?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              (v.business_unit_id as string) || null,
              String(v.code).trim(),
              String(v.name).trim(),
              String(v.center_kind),
              (v.manager_email as string) || null,
              email,
            ),
        ],
        'rti_finance',
        id,
        'PROFIT_CENTER_CREATE',
        { code: v.code, kind: v.center_kind },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'register_coa_hierarchy') {
      erpAssert(roleDef.canMake, 'Role tidak memiliki izin mengelola Chart of Accounts', 403);
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpId(v.account_id) &&
          erpText(v.account_group, 3, 120) &&
          ['debit', 'credit'].includes(String(v.normal_balance)) &&
          erpDate(v.effective_from),
        'Metadata hierarki COA tidak valid',
      );
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_coa_hierarchy(tenant_id,account_id,legal_entity_id,parent_account_id,classification,account_group,normal_balance,is_header,is_control_account,allow_manual_posting,consolidation_code,effective_from,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              TENANT,
              v.account_id as string,
              v.legal_entity_id as string,
              (v.parent_account_id as string) || null,
              String(v.classification || 'asset'),
              String(v.account_group).trim(),
              String(v.normal_balance),
              v.is_header ? 1 : 0,
              v.is_control_account ? 1 : 0,
              v.is_header ? 0 : v.allow_manual_posting === false ? 0 : 1,
              (v.consolidation_code as string) || null,
              v.effective_from as string,
              email,
            ),
        ],
        'rti_finance',
        v.account_id as string,
        'COA_HIERARCHY_SET',
        { classification: v.classification, normal_balance: v.normal_balance },
      );
      return erpReply({ success: true, id: v.account_id }, 201);
    }

    // This existing master is tenant-wide, not legal-entity-specific. A role for
    // one entity alone must never authorize a change to the shared rate table.
    if (action === 'register_exchange_rate' || action === 'approve_exchange_rate') {
      const approving=action==='approve_exchange_rate';
      const scopeGuard="EXISTS(SELECT 1 FROM rticore_erp_org_units u WHERE u.tenant_id=? AND u.kind='legal_entity' AND u.active=1) AND NOT EXISTS(SELECT 1 FROM rticore_erp_org_units u WHERE u.tenant_id=? AND u.kind='legal_entity' AND u.active=1 AND NOT EXISTS(SELECT 1 FROM rticore_finance_role_assignments a WHERE a.tenant_id=u.tenant_id AND a.legal_entity_id=u.id AND lower(a.email)=? AND a.status='approved' AND a.business_unit_id IS NULL AND a.department_id IS NULL AND "+(approving?"a.finance_role IN ('cfo','financial_controller')":"a.finance_role='financial_controller'")+"))";
      const scopeArgs=[TENANT,TENANT,email.toLowerCase()];
      const scope=await db.prepare('SELECT CASE WHEN ('+scopeGuard+') THEN 1 ELSE 0 END AS allowed').bind(...scopeArgs).first<{allowed:number}>();
      erpAssert(Number(scope?.allowed)===1,'Master kurs bersama memerlukan penugasan Finance yang disetujui untuk seluruh legal entity aktif',403);
      const currencies=['USD','EUR','SGD','JPY','GBP','AUD','CNY','HKD','MYR','SAR'];
      const validRate=(from:unknown,to:unknown,date:unknown,rate:unknown,source:unknown)=>typeof from==='string'&&currencies.includes(from)&&to==='IDR'&&erpDate(date)&&erpPositiveCents(rate)&&Number(rate)<=10_000_000_000_000&&erpText(source,3,120);
      if(!approving){
        const from=String(v.from_currency||'').toUpperCase();
        const to=String(v.to_currency||'IDR').toUpperCase();
        erpAssert(validRate(from,to,v.effective_date,v.rate_micro,v.source_reference),'Parameter kurs mata uang tidak valid');
        const id=crypto.randomUUID();
        await erpAtom(a.identity,scopeGuard,scopeArgs,[
          db.prepare('INSERT INTO rticore_finance_exchange_rates(id,tenant_id,from_currency,to_currency,effective_date,rate_micro,source_reference,created_by) VALUES(?,?,?,?,?,?,?,?)')
            .bind(id,TENANT,from,to,v.effective_date as string,Number(v.rate_micro),String(v.source_reference).trim(),email),
        ],'rti_finance',id,'FX_RATE_CREATE',{from,to,effective_date:v.effective_date,rate_micro:v.rate_micro});
        return erpReply({success:true,id},201);
      }
      erpAssert(erpId(v.id)&&erpText(v.review_notes,12,500),'ID kurs dan catatan review minimal 12 karakter wajib diisi');
      const row=await db.prepare('SELECT id,from_currency,to_currency,effective_date,rate_micro,source_reference,created_by,status FROM rticore_finance_exchange_rates WHERE tenant_id=? AND id=?').bind(TENANT,v.id as string).first<{id:string;from_currency:string;to_currency:string;effective_date:string;rate_micro:number|string;source_reference:string;created_by:string;status:string}>();
      erpAssert(row&&row.status==='draft','Kurs tidak ditemukan atau tidak berstatus draft',409);
      erpAssert(row.created_by.toLowerCase()!==email.toLowerCase(),'Maker dilarang menyetujui kurs sendiri',403);
      erpAssert(validRate(row.from_currency,row.to_currency,row.effective_date,Number(row.rate_micro),row.source_reference),'Kurs draft tidak memenuhi kebijakan referensi IDR',409);
      await erpAtom(a.identity,scopeGuard+" AND EXISTS(SELECT 1 FROM rticore_finance_exchange_rates WHERE tenant_id=? AND id=? AND status='draft' AND lower(created_by)<>? AND from_currency=? AND to_currency=? AND effective_date=? AND rate_micro=? AND source_reference=?)",[...scopeArgs,TENANT,row.id,email.toLowerCase(),row.from_currency,row.to_currency,row.effective_date,Number(row.rate_micro),row.source_reference],[
        db.prepare("UPDATE rticore_finance_exchange_rates SET status='approved',approved_by=? WHERE tenant_id=? AND id=? AND status='draft'").bind(email,TENANT,row.id),
      ],'rti_finance',row.id,'FX_RATE_APPROVE',{from:row.from_currency,to:row.to_currency,effective_date:row.effective_date,rate_micro:Number(row.rate_micro),review_notes:String(v.review_notes).trim()});
      return erpReply({success:true,id:row.id});
    }

    // =========================================================================
    // WP02: CONFIGURABLE POSTING RULES & DIMENSIONAL DOUBLE-ENTRY JOURNAL (F03)
    // =========================================================================
    if (action === 'create_posting_rule') {
      erpAssert(roleDef.canMake, 'Hanya Maker Finance yang dapat membuat Posting Rule', 403);
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpText(v.rule_code, 3, 60) &&
          erpText(v.business_event, 3, 80) &&
          erpId(v.debit_account_id) &&
          erpId(v.credit_account_id) &&
          v.debit_account_id !== v.credit_account_id &&
          erpText(v.policy_reference, 6, 200) &&
          erpDate(v.effective_from),
        'Parameter Posting Rule tidak valid atau akun debit/kredit sama',
      );
      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_posting_rules(id,tenant_id,legal_entity_id,rule_code,business_event,journal_type,service_category,tax_treatment,debit_account_id,credit_account_id,policy_reference,effective_from,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              String(v.rule_code).trim(),
              String(v.business_event).trim(),
              String(v.journal_type || 'general'),
              String(v.service_category || '*'),
              String(v.tax_treatment || '*'),
              v.debit_account_id as string,
              v.credit_account_id as string,
              String(v.policy_reference).trim(),
              v.effective_from as string,
              email,
            ),
        ],
        'rti_finance',
        id,
        'POSTING_RULE_CREATE',
        { rule_code: v.rule_code, business_event: v.business_event },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'approve_posting_rule') {
      erpAssert(roleDef.canApprove && erpId(v.id) && erpText(v.review_notes, 12, 500), 'Approval Posting Rule wajib Approver independen dan catatan', 403);
      const rule = await db
        .prepare('SELECT id, created_by, status, version FROM rticore_finance_posting_rules WHERE tenant_id=? AND id=?')
        .bind(TENANT, v.id as string)
        .first<{ id: string; created_by: string; status: string; version: number }>();
      erpAssert(rule && rule.status === 'draft', 'Posting Rule tidak berstatus draft', 409);
      erpAssert(rule.created_by.toLowerCase() !== email.toLowerCase(), 'Maker dilarang menyetujui Posting Rule sendiri', 403);
      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_finance_posting_rules WHERE tenant_id=? AND id=? AND status='draft')",
        [TENANT, rule.id],
        [
          db
            .prepare("UPDATE rticore_finance_posting_rules SET status='approved', approved_by=?, review_notes=? WHERE tenant_id=? AND id=?")
            .bind(email, v.review_notes as string, TENANT, rule.id),
        ],
        'rti_finance',
        rule.id,
        'POSTING_RULE_APPROVE',
        {},
      );
      return erpReply({ success: true });
    }

    if (action === 'create_dimensional_journal') {
      erpAssert(roleDef.canMake, 'Role tidak memiliki kewenangan membuat draft jurnal', 403);
      erpAssert(
        erpId(v.legal_entity_id) && erpId(v.period_id) && erpText(v.memo, 12, 500) && erpText(v.source_key, 3, 160),
        'Header jurnal tidak lengkap',
      );
      const periodRow = await db
        .prepare('SELECT id, period, status FROM rticore_gl_periods WHERE tenant_id=? AND id=? AND legal_entity_id=?')
        .bind(TENANT, v.period_id as string, v.legal_entity_id as string)
        .first<{ id: string; period: string; status: 'open' | 'closed' }>();
      erpAssert(periodRow, 'Periode akuntansi tidak ditemukan', 404);

      const pCtrl = await db
        .prepare('SELECT close_stage FROM rticore_finance_period_controls WHERE tenant_id=? AND period_id=?')
        .bind(TENANT, periodRow.id)
        .first<{ close_stage: 'open' | 'soft_close' | 'under_review' | 'approved' | 'hard_close' }>();

      const activeAccs = await db
        .prepare('SELECT id FROM rticore_gl_accounts WHERE tenant_id=? AND legal_entity_id=? AND active=1')
        .bind(TENANT, v.legal_entity_id as string)
        .all<{ id: string }>();
      const headerAccs = await db
        .prepare('SELECT account_id FROM rticore_finance_coa_hierarchy WHERE tenant_id=? AND legal_entity_id=? AND is_header=1')
        .bind(TENANT, v.legal_entity_id as string)
        .all<{ account_id: string }>();

      const lines = Array.isArray(v.lines) ? (v.lines as Array<Record<string, unknown>>) : [];
      const validation = validateDoubleEntryJournal({
        lines: lines.map(l => ({
          account_id: String(l.account_id || ''),
          debit_cents: Number(l.debit_cents),
          credit_cents: Number(l.credit_cents),
          description: String(l.description || ''),
        })),
        periodStatus: pCtrl ? pCtrl.close_stage : periodRow.status,
        journalType: (v.journal_type as JournalType) || 'general',
        exchangeRateMicro: v.exchange_rate_micro !== undefined ? Number(v.exchange_rate_micro) : 1_000_000,
        activeAccountIds: new Set(activeAccs.results.map(x => x.id)),
        headerOnlyAccountIds: new Set(headerAccs.results.map(x => x.account_id)),
      });
      if (!validation.ok) {
        throw new ERPError(`${validation.code}: ${validation.message}`, 422);
      }

      const journalId = crypto.randomUUID();
      const sourceType = ['manual', 'ar', 'ap', 'expense', 'reversal'].includes(String(v.source_type))
        ? String(v.source_type)
        : 'manual';
      const writes = [
        db
          .prepare(
            'INSERT INTO rticore_gl_journals(id,tenant_id,legal_entity_id,period_id,source_type,source_key,memo,created_by) VALUES(?,?,?,?,?,?,?,?)',
          )
          .bind(
            journalId,
            TENANT,
            v.legal_entity_id as string,
            periodRow.id,
            sourceType,
            String(v.source_key).trim(),
            String(v.memo).trim(),
            email,
          ),
        db
          .prepare(
            'INSERT INTO rticore_finance_journal_workflows(tenant_id,journal_id,legal_entity_id,journal_type,lifecycle_stage,currency,exchange_rate_micro,posting_rule_id,supporting_document_id,submitted_by,submitted_at) VALUES(?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)',
          )
          .bind(
            TENANT,
            journalId,
            v.legal_entity_id as string,
            String(v.journal_type || 'general'),
            v.auto_submit ? 'submitted' : 'draft',
            String(v.currency || 'IDR'),
            Number(v.exchange_rate_micro || 1_000_000),
            (v.posting_rule_id as string) || null,
            (v.supporting_document_id as string) || null,
            email,
          ),
      ];

      for (const line of lines) {
        const lineId = crypto.randomUUID();
        writes.push(
          db
            .prepare('INSERT INTO rticore_gl_lines(id,tenant_id,journal_id,account_id,debit_cents,credit_cents,description) VALUES(?,?,?,?,?,?,?)')
            .bind(
              lineId,
              TENANT,
              journalId,
              String(line.account_id),
              Number(line.debit_cents),
              Number(line.credit_cents),
              String(line.description || ''),
            ),
        );
        const dim = (line.dimensions as Record<string, unknown>) || {};
        writes.push(
          db
            .prepare(
              'INSERT INTO rticore_finance_journal_dimensions(tenant_id,line_id,journal_id,legal_entity_id,business_unit_id,department_id,cost_center_id,profit_center_id,project_id,contract_id,customer_id,vendor_id,product_code,service_category,currency,foreign_amount_cents,period_code) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              TENANT,
              lineId,
              journalId,
              v.legal_entity_id as string,
              (dim.business_unit_id as string) || null,
              (dim.department_id as string) || null,
              (dim.cost_center_id as string) || null,
              (dim.profit_center_id as string) || null,
              (dim.project_id as string) || null,
              (dim.contract_id as string) || null,
              (dim.customer_id as string) || null,
              (dim.vendor_id as string) || null,
              (dim.product_code as string) || null,
              (dim.service_category as string) || null,
              String(dim.currency || v.currency || 'IDR'),
              Number(dim.foreign_amount_cents || line.debit_cents || line.credit_cents || 0),
              periodRow.period,
            ),
        );
      }

      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_gl_periods p WHERE p.tenant_id=? AND p.id=? AND p.legal_entity_id=? AND p.status='open' AND NOT EXISTS(SELECT 1 FROM rticore_finance_period_controls c WHERE c.tenant_id=p.tenant_id AND c.period_id=p.id AND c.close_stage!='open'))",
        [TENANT, periodRow.id, legalEntityId],
        writes,
        'rti_finance',
        journalId,
        'DIMENSIONAL_JOURNAL_CREATE',
        { total_debit_cents: validation.totalDebitCents, lines: lines.length },
      );
      return erpReply({ success: true, id: journalId, totalDebitCents: validation.totalDebitCents }, 201);
    }

    if (action === 'approve_and_post_journal') {
      erpAssert(erpId(v.journal_id) && erpText(v.review_notes, 12, 500), 'ID jurnal dan catatan review wajib');
      const j = await db
        .prepare(
          'SELECT j.id, j.legal_entity_id, j.created_by, j.status, j.version, j.source_type, coalesce((SELECT sum(l.debit_cents) FROM rticore_gl_lines l WHERE l.tenant_id=j.tenant_id AND l.journal_id=j.id),0) AS debit_cents FROM rticore_gl_journals j WHERE j.tenant_id=? AND j.id=?',
        )
        .bind(TENANT, v.journal_id as string)
        .first<{ id: string; legal_entity_id: string; created_by: string; status: string; version: number; debit_cents: number; source_type: string }>();
      erpAssert(j, 'Jurnal tidak ditemukan', 404);
      await requireFinanceEntity(a.identity, j.legal_entity_id);
      erpAssert(legalEntityId === j.legal_entity_id, 'Legal entity jurnal tidak sesuai', 403);
      erpAssert(j.status === 'draft', 'Jurnal sudah diproses', 409);
      erpAssert(j.source_type !== 'camsrti', 'Use scoped CAMS Inbox independent approval', 403);

      const authCheck = validateFinanceApprovalAuthority({
        makerEmail: j.created_by,
        approverEmail: email,
        approverRole: financeRole,
        customApprovalLimitCents: customLimitCents,
        transactionAmountCents: Number(j.debit_cents),
        requireMakerChecker: true,
      });
      if (!authCheck.ok) {
        throw new ERPError(`${authCheck.code}: ${authCheck.message}`, 403);
      }

      erpAssert(v.post_immediately === undefined || typeof v.post_immediately === 'boolean', 'post_immediately harus boolean', 422);
      const workflow = await db.prepare("SELECT lifecycle_stage, version FROM rticore_finance_journal_workflows WHERE tenant_id=? AND legal_entity_id=? AND journal_id=?")
        .bind(TENANT, legalEntityId, j.id).first<{ lifecycle_stage: string; version: number }>();
      erpAssert(workflow && ['draft', 'submitted'].includes(workflow.lifecycle_stage), 'Workflow jurnal tidak ditemukan atau tidak dapat disetujui', 409);
      const post = v.post_immediately === true;
      erpAssert(!post || roleDef.canPost, 'Role tidak memiliki kewenangan posting', 403);
      const writes = [
        db.prepare("UPDATE rticore_gl_journals SET status='approved', version=version+1, reviewed_by=?, review_notes=?, reviewed_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND legal_entity_id=? AND id=?")
          .bind(email, v.review_notes as string, TENANT, legalEntityId, j.id),
        db.prepare("UPDATE rticore_finance_journal_workflows SET lifecycle_stage='approved', checked_by=?, checked_at=CURRENT_TIMESTAMP, approved_by=?, approved_at=CURRENT_TIMESTAMP, version=version+1 WHERE tenant_id=? AND legal_entity_id=? AND journal_id=? AND lifecycle_stage=? AND version=?")
          .bind(email, email, TENANT, legalEntityId, j.id, workflow.lifecycle_stage, workflow.version),
      ];
      if (post) writes.push(
        operationEvent(db, 'rti_finance', j.id, 'JOURNAL_APPROVED', email, { amount_cents: j.debit_cents }),
        db.prepare("UPDATE rticore_gl_journals SET status='posted', version=version+1, posted_by=?, posted_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND legal_entity_id=? AND id=?").bind(email,TENANT,legalEntityId,j.id),
        db.prepare("UPDATE rticore_finance_journal_workflows SET lifecycle_stage='posted', posted_by=?, posted_at=CURRENT_TIMESTAMP, version=version+1 WHERE tenant_id=? AND legal_entity_id=? AND journal_id=? AND lifecycle_stage='approved' AND version=?").bind(email,TENANT,legalEntityId,j.id,Number(workflow.version)+1),
      );
      await erpAtom(a.identity,
        "EXISTS(SELECT 1 FROM rticore_gl_journals j JOIN rticore_gl_periods p ON p.tenant_id=j.tenant_id AND p.id=j.period_id AND p.legal_entity_id=j.legal_entity_id WHERE j.tenant_id=? AND j.legal_entity_id=? AND j.id=? AND j.status='draft' AND j.source_type!='camsrti' AND j.version=? AND p.status='open' AND NOT EXISTS(SELECT 1 FROM rticore_finance_period_controls c WHERE c.tenant_id=p.tenant_id AND c.period_id=p.id AND c.close_stage!='open') AND EXISTS(SELECT 1 FROM rticore_finance_journal_workflows w WHERE w.tenant_id=j.tenant_id AND w.legal_entity_id=j.legal_entity_id AND w.journal_id=j.id AND w.lifecycle_stage=? AND w.version=?))",
        [TENANT, legalEntityId, j.id, j.version, workflow.lifecycle_stage, workflow.version], writes, 'rti_finance', j.id,
        post ? 'JOURNAL_POSTED' : 'JOURNAL_APPROVED', { amount_cents: j.debit_cents });
      return erpReply({ success: true });
    }

    // =========================================================================
    // WP03: RTICORE DOCKING MANAGEMENT CENTER & EVENT PROCESSING (F25)
    // =========================================================================
    if (action === 'configure_docking') {
      erpAssert(
        ['super_admin', 'cfo'].includes(financeRole),
        'Konfigurasi RTICore Docking hanya dapat diubah oleh Super Admin atau CFO',
        403,
      );
      erpAssert(
        ['standalone', 'docked', 'multi_entity'].includes(String(v.operating_mode)) &&
          ['connected', 'disconnected', 'degraded'].includes(String(v.connection_status || 'connected')) &&
          erpText(v.rticore_endpoint, 5, 240),
        'Konfigurasi Docking tidak valid',
      );
      erpAssert(v.id === undefined || erpId(v.id), 'ID koneksi Docking tidak valid', 422);
      const id = erpId(v.id) ? (v.id as string) : crypto.randomUUID();
      erpAssert(erpText(v.webhook_secret, 32, 512), 'Webhook secret wajib minimal 32 karakter', 422);
      const secretHash = await sha256Hex(v.webhook_secret as string);
      const eventsJson = JSON.stringify(
        Array.isArray(v.subscribed_events) ? v.subscribed_events : RTICORE_DOCKING_EVENT_TYPES,
      );
      await erpAtom(
        a.identity,
        'NOT EXISTS(SELECT 1 FROM rticore_finance_docking_connections WHERE id=? AND tenant_id<>?)',
        [id, TENANT],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_docking_connections(id,tenant_id,operating_mode,connection_status,rticore_endpoint,auth_protocol,webhook_secret_sha256,subscribed_events_json,last_health_check_at,last_health_status,configured_by) VALUES(?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP,?,?) ON CONFLICT(id) DO UPDATE SET operating_mode=excluded.operating_mode, connection_status=excluded.connection_status, rticore_endpoint=excluded.rticore_endpoint, subscribed_events_json=excluded.subscribed_events_json, last_health_check_at=CURRENT_TIMESTAMP, version=rticore_finance_docking_connections.version+1, updated_at=CURRENT_TIMESTAMP WHERE rticore_finance_docking_connections.tenant_id=excluded.tenant_id',
            )
            .bind(
              id,
              TENANT,
              String(v.operating_mode),
              String(v.connection_status || 'connected'),
              String(v.rticore_endpoint).trim(),
              String(v.auth_protocol || 'in_cluster_atomic'),
              secretHash,
              eventsJson,
              String(v.connection_status) === 'disconnected' ? 'warning' : 'healthy',
              email,
            ),
        ],
        'rti_finance',
        id,
        'DOCKING_CONFIGURE',
        { operating_mode: v.operating_mode, connection_status: v.connection_status },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'register_integration_mapping') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          ['tenant', 'user', 'customer', 'vendor', 'contract', 'project', 'service_catalog', 'coa'].includes(String(v.domain)) &&
          erpText(v.rticore_source_id, 2, 120) &&
          erpText(v.finance_target_id, 2, 120),
        'Parameter mapping integrasi tidak valid',
      );
      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_integration_mappings(id,tenant_id,legal_entity_id,domain,rticore_source_id,finance_target_id,mapping_meta_json,created_by) VALUES(?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              String(v.domain),
              String(v.rticore_source_id).trim(),
              String(v.finance_target_id).trim(),
              JSON.stringify(v.mapping_meta || {}),
              email,
            ),
        ],
        'rti_finance',
        id,
        'DOCKING_MAPPING_CREATE',
        { domain: v.domain, source: v.rticore_source_id, target: v.finance_target_id },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'ingest_docking_event') {
      const checked = validateDockingEventEnvelope(v, Date.now(), 300);
      if (!checked.ok) {
        throw new ERPError(`${checked.code}: ${checked.message}`, 422);
      }
      const env = checked.envelope;
      erpAssert(env.tenant_id === TENANT && env.legal_entity_id === legalEntityId, 'Cross-tenant atau cross-entity event injection ditolak', 403);

      // Deduplication check on idempotency_key
      const existing = await db
        .prepare('SELECT id, status FROM rticore_finance_integration_events WHERE tenant_id=? AND idempotency_key=?')
        .bind(TENANT, env.idempotency_key)
        .first<{ id: string; status: string }>();
      if (existing) {
        throw new ERPError('DOCKING_DUPLICATE_EVENT_IDEMPOTENCY: Event dengan idempotency key ini sudah pernah diterima', 409);
      }

      const payloadJson = JSON.stringify(env.payload);
      const payloadSha = await sha256Hex(payloadJson);
      const simulateFailure = env.payload.simulate_failure === true;
      const status = simulateFailure ? 'failed' : 'validated';

      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_integration_events(id,tenant_id,legal_entity_id,direction,event_type,source_system,source_document_id,correlation_id,idempotency_key,schema_version,payload_json,payload_sha256,status,error_message,event_timestamp,processed_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              env.event_id,
              TENANT,
              env.legal_entity_id,
              'inbox',
              env.event_type,
              env.source_system,
              env.source_document_id,
              env.correlation_id,
              env.idempotency_key,
              env.schema_version,
              payloadJson,
              payloadSha,
              status,
              simulateFailure ? 'Simulated transient processing failure; queued for retry/DLQ' : null,
              env.timestamp,
              email,
            ),
        ],
        'rti_finance',
        env.event_id,
        'DOCKING_EVENT_INGEST',
        { event_type: env.event_type, idempotency_key: env.idempotency_key, status },
      );
      return erpReply({
        success: true,
        id: env.event_id,
        status,
        notice: 'Event ingested into transactional inbox. Per Section 6.4, no journal is auto-posted without accounting policy validation and approval.',
      }, 201);
    }

    if (action === 'retry_docking_event') {
      erpAssert(erpId(v.event_id), 'Event ID wajib');
      erpAssert(roleDef.canApprove && roleDef.canCheck, 'Kewenangan review Finance diperlukan untuk retry', 403);
      erpAssert(legalEntityId, 'Legal entity wajib', 403);
      const ev = await db.prepare('SELECT id, status, retry_count, payload_json, payload_sha256 FROM rticore_finance_integration_events WHERE tenant_id=? AND legal_entity_id=? AND id=?')
        .bind(TENANT, legalEntityId, v.event_id as string)
        .first<{ id: string; status: string; retry_count: number; payload_json: string; payload_sha256: string }>();
      erpAssert(ev, 'Event tidak ditemukan', 404);
      erpAssert(['failed','dead_letter'].includes(ev.status), 'Hanya event gagal atau karantina yang dapat di-retry', 409);
      const previousRetry = Number(ev.retry_count);
      erpAssert(Number.isSafeInteger(previousRetry) && previousRetry >= 0 && previousRetry < 2147483647, 'Retry counter invalid; reconciliation required', 409);
      const nextRetry = previousRetry + 1;
      const quarantine = v.move_to_dlq === true || nextRetry > 3;
      if (!quarantine) {
        erpAssert(await verifyFinancePayload(ev.payload_json, ev.payload_sha256), 'Integritas payload gagal; rekonsiliasi diperlukan', 409);
        const parsed: unknown = JSON.parse(ev.payload_json);
        erpAssert(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed), 'Payload event tidak valid', 409);
      }
      // Retry only revalidates the queue entry; it is not an accounting or delivery acknowledgement.
      const nextStatus = quarantine ? 'dead_letter' : 'validated';
      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_finance_integration_events WHERE tenant_id=? AND legal_entity_id=? AND id=? AND status=? AND retry_count=? AND payload_json=? AND payload_sha256=?)",
        [TENANT, legalEntityId, ev.id, ev.status, ev.retry_count, ev.payload_json, ev.payload_sha256],
        [db.prepare('UPDATE rticore_finance_integration_events SET status=?, retry_count=?, error_message=?, processed_at=NULL, processed_by=? WHERE tenant_id=? AND legal_entity_id=? AND id=?')
          .bind(nextStatus, nextRetry, quarantine ? 'Quarantined; independent reconciliation required' : null, email, TENANT, legalEntityId, ev.id)],
        'rti_finance', ev.id, 'DOCKING_EVENT_RETRY', { nextStatus, nextRetry },
      );
      return erpReply({ success: true, status: nextStatus, retry_count: nextRetry });
    }

    // =========================================================================
    // WP04: AR, BILLING, AP VENDOR BANK DUAL-CONTROL, TREASURY & BANK RECON (F04-F08)
    // =========================================================================
    if (action === 'create_ar_adjustment') {
      erpAssert(roleDef.canMake, 'Hanya Maker Finance/AR yang dapat membuat AR Adjustment', 403);
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpId(v.customer_id) &&
          ['credit_note', 'debit_note', 'customer_deposit', 'dispute_hold', 'bad_debt_provision', 'bad_debt_writeoff'].includes(String(v.adjustment_kind)) &&
          erpText(v.document_number, 3, 80) &&
          erpPositiveCents(v.amount_cents) &&
          erpText(v.reason, 12, 500) &&
          erpId(v.evidence_document_id),
        'Parameter AR Adjustment (Credit/Debit Note/Deposit/Dispute/Bad Debt) tidak lengkap',
      );
      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_ar_adjustments(id,tenant_id,legal_entity_id,customer_id,invoice_id,adjustment_kind,document_number,amount_cents,tax_cents,reason,evidence_document_id,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              v.customer_id as string,
              (v.invoice_id as string) || null,
              String(v.adjustment_kind),
              String(v.document_number).trim(),
              Number(v.amount_cents),
              Number(v.tax_cents || 0),
              String(v.reason).trim(),
              v.evidence_document_id as string,
              email,
            ),
        ],
        'rti_finance',
        id,
        'AR_ADJUSTMENT_CREATE',
        { kind: v.adjustment_kind, amount_cents: v.amount_cents },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'allocate_ar_payment') {
      erpAssert(roleDef.canMake, 'Hanya AR/Treasury Officer yang dapat mengalokasikan pembayaran', 403);
      erpAssert(
        erpId(v.payment_id) && erpId(v.invoice_id) && erpPositiveCents(v.allocated_cents) && erpDate(v.allocation_date),
        'Parameter alokasi pembayaran tidak valid',
      );
      const pay = await db
        .prepare('SELECT id, amount_cents, status FROM rticore_billing_payments WHERE tenant_id=? AND id=?')
        .bind(TENANT, v.payment_id as string)
        .first<{ id: string; amount_cents: number; status: string }>();
      const inv = await db
        .prepare('SELECT id, amount_cents, vat_cents, status FROM rticore_billing_invoices WHERE tenant_id=? AND id=?')
        .bind(TENANT, v.invoice_id as string)
        .first<{ id: string; amount_cents: number; vat_cents: number; status: string }>();
      erpAssert(pay && pay.status === 'approved' && inv && inv.status === 'approved', 'Payment dan Invoice harus berstatus approved', 409);

      const prevAlloc = await db
        .prepare('SELECT coalesce(sum(allocated_cents),0) AS s FROM rticore_finance_ar_payment_allocations WHERE tenant_id=? AND payment_id=?')
        .bind(TENANT, pay.id)
        .first<{ s: number }>();
      const totalAllocated = Number(prevAlloc?.s || 0) + Number(v.allocated_cents);
      erpAssert(totalAllocated <= Number(pay.amount_cents), 'Alokasi pembayaran melebihi nilai bukti kas diterima', 422);

      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_billing_payments WHERE tenant_id=? AND id=? AND status='approved' AND amount_cents=?) AND (SELECT coalesce(sum(allocated_cents),0) FROM rticore_finance_ar_payment_allocations WHERE tenant_id=? AND payment_id=?)=?",
        [TENANT, pay.id, Number(pay.amount_cents), TENANT, pay.id, Number(prevAlloc?.s || 0)],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_ar_payment_allocations(id,tenant_id,payment_id,invoice_id,allocated_cents,allocation_date,created_by) VALUES(?,?,?,?,?,?,?)',
            )
            .bind(id, TENANT, pay.id, inv.id, Number(v.allocated_cents), v.allocation_date as string, email),
        ],
        'rti_finance',
        id,
        'AR_PAYMENT_ALLOCATE',
        { payment_id: pay.id, invoice_id: inv.id, allocated_cents: v.allocated_cents },
      );
      return erpReply({ success: true, id, unallocatedRemainingCents: Number(pay.amount_cents) - totalAllocated }, 201);
    }

    if (action === 'request_vendor_bank_change') {
      erpAssert(roleDef.canMake, 'Hanya Maker AP/Procurement yang dapat mengajukan rekening bank vendor', 403);
      erpAssert(
        erpId(v.vendor_id) && erpId(v.purchase_order_id) &&
          erpText(v.bank_name, 3, 120) &&
          erpText(v.account_holder_name, 3, 160) &&
          erpText(v.masked_account_number, 4, 32) &&
          erpText(v.change_reason, 12, 500) &&
          erpId(v.evidence_document_id),
        'Pengajuan rekening bank vendor wajib menyertakan alasan dan dokumen bukti',
      );
      const scopeArgs = [TENANT, v.purchase_order_id as string, v.vendor_id as string, legalEntityId, v.evidence_document_id as string];
      erpAssert(await db.prepare("SELECT 1 AS ok WHERE "+"EXISTS(SELECT 1 FROM rticore_purchase_orders p JOIN rticore_erp_opportunity_scopes os ON os.tenant_id=p.tenant_id AND os.opportunity_id=p.opportunity_id JOIN rticore_document_library d ON d.tenant_id=p.tenant_id AND d.opportunity_id=p.opportunity_id WHERE p.tenant_id=? AND p.id=? AND p.vendor_id=? AND p.status='approved' AND os.status='approved' AND os.legal_entity_id=? AND d.id=?)").bind(...scopeArgs).first(), 'Vendor, PO atau dokumen bukti bukan milik legal entity yang disetujui', 403);
      const id = crypto.randomUUID();
      const accHash = await sha256Hex(`${v.vendor_id}:${v.bank_name}:${v.masked_account_number}`);
      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_purchase_orders p JOIN rticore_erp_opportunity_scopes os ON os.tenant_id=p.tenant_id AND os.opportunity_id=p.opportunity_id JOIN rticore_document_library d ON d.tenant_id=p.tenant_id AND d.opportunity_id=p.opportunity_id WHERE p.tenant_id=? AND p.id=? AND p.vendor_id=? AND p.status='approved' AND os.status='approved' AND os.legal_entity_id=? AND d.id=?)",
        scopeArgs,
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_vendor_bank_accounts(id,tenant_id,vendor_id,bank_name,account_holder_name,masked_account_number,account_hash_sha256,change_reason,evidence_document_id,created_by) VALUES(?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.vendor_id as string,
              String(v.bank_name).trim(),
              String(v.account_holder_name).trim(),
              String(v.masked_account_number).trim(),
              accHash,
              String(v.change_reason).trim(),
              v.evidence_document_id as string,
              email,
            ),
          db.prepare('INSERT INTO rticore_finance_vendor_bank_scopes(tenant_id,bank_account_id,legal_entity_id,purchase_order_id) VALUES(?,?,?,?)')
            .bind(TENANT,id,legalEntityId,v.purchase_order_id as string),
        ],
        'rti_finance',
        id,
        'VENDOR_BANK_CHANGE_REQUEST',
        { vendor_id: v.vendor_id, bank_name: v.bank_name },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'approve_vendor_bank_change') {
      erpAssert(roleDef.canApprove && erpId(v.id), 'Persetujuan rekening bank vendor wajib Approver independen', 403);
      const vb = await db
        .prepare('SELECT id, created_by, status, version FROM rticore_finance_vendor_bank_accounts WHERE tenant_id=? AND id=?')
        .bind(TENANT, v.id as string)
        .first<{ id: string; created_by: string; status: string; version: number }>();
      erpAssert(vb && vb.status === 'pending_approval', 'Rekening bank vendor sudah diproses', 409);
      erpAssert(
        vb.created_by.toLowerCase() !== email.toLowerCase(),
        'Segregation of Duties: Pembuat perubahan rekening bank vendor dilarang menyetujui sendiri',
        403,
      );
      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_finance_vendor_bank_accounts b JOIN rticore_finance_vendor_bank_scopes sc ON sc.tenant_id=b.tenant_id AND sc.bank_account_id=b.id JOIN rticore_purchase_orders p ON p.tenant_id=sc.tenant_id AND p.id=sc.purchase_order_id AND p.vendor_id=b.vendor_id JOIN rticore_erp_opportunity_scopes os ON os.tenant_id=p.tenant_id AND os.opportunity_id=p.opportunity_id WHERE b.tenant_id=? AND b.id=? AND b.status='pending_approval' AND b.version=? AND sc.legal_entity_id=? AND os.legal_entity_id=sc.legal_entity_id AND os.status='approved' AND p.status='approved')",
        [TENANT, vb.id, vb.version, legalEntityId],
        [
          db
            .prepare(
              "UPDATE rticore_finance_vendor_bank_accounts SET status=?, version=version+1, approved_by=?, approved_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=?",
            )
            .bind(v.approve === false ? 'rejected' : 'approved', email, TENANT, vb.id),
        ],
        'rti_finance',
        vb.id,
        'VENDOR_BANK_CHANGE_APPROVE',
        { approved: v.approve !== false },
      );
      return erpReply({ success: true });
    }

    if (action === 'import_bank_statement') {
      erpAssert(roleDef.canMake, 'Hanya Treasury/Accounting Officer yang dapat mengimpor mutasi rekening koran', 403);
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpId(v.bank_account_id) &&
          erpText(v.statement_number, 3, 80) &&
          erpDate(v.period_start) &&
          erpDate(v.period_end) &&
          Number.isSafeInteger(v.opening_balance_cents) &&
          Number.isSafeInteger(v.closing_balance_cents),
        'Header rekening koran (Bank Statement) tidak valid',
      );
      const stmtId = crypto.randomUUID();
      const lines = Array.isArray(v.lines) ? (v.lines as Array<Record<string, unknown>>) : [];
      const writes = [
        db
          .prepare(
            'INSERT INTO rticore_finance_bank_statements(id,tenant_id,legal_entity_id,bank_account_id,statement_number,period_start,period_end,opening_balance_cents,closing_balance_cents,imported_by) VALUES(?,?,?,?,?,?,?,?,?,?)',
          )
          .bind(
            stmtId,
            TENANT,
            v.legal_entity_id as string,
            v.bank_account_id as string,
            String(v.statement_number).trim(),
            v.period_start as string,
            v.period_end as string,
            Number(v.opening_balance_cents),
            Number(v.closing_balance_cents),
            email,
          ),
      ];

      for (const l of lines) {
        erpAssert(
          erpDate(l.tx_date) &&
            erpText(l.external_reference, 2, 100) &&
            ['inflow', 'outflow'].includes(String(l.direction)) &&
            erpPositiveCents(l.amount_cents),
          'Baris mutasi bank tidak valid',
        );
        writes.push(
          db
            .prepare(
              'INSERT INTO rticore_finance_bank_statement_lines(id,tenant_id,statement_id,tx_date,external_reference,description,direction,amount_cents,match_status,matched_source_type,matched_source_id,reconciled_by,reconciled_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)',
            )
            .bind(
              crypto.randomUUID(),
              TENANT,
              stmtId,
              l.tx_date as string,
              String(l.external_reference).trim(),
              String(l.description || 'Bank statement transaction'),
              String(l.direction),
              Number(l.amount_cents),
              l.matched_source_id ? 'matched' : 'unmatched',
              (l.matched_source_type as string) || null,
              (l.matched_source_id as string) || null,
              l.matched_source_id ? email : null,
            ),
        );
      }

      await erpAtom(a.identity, '1=1', [], writes, 'rti_finance', stmtId, 'BANK_STATEMENT_IMPORT', {
        statement_number: v.statement_number,
        line_count: lines.length,
      });
      return erpReply({ success: true, id: stmtId }, 201);
    }

    if (action === 'generate_cash_forecast') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          ['weekly_13w', 'monthly_12m'].includes(String(v.horizon_kind)) &&
          erpText(v.bucket_label, 2, 40) &&
          erpDate(v.bucket_start) &&
          erpDate(v.bucket_end) &&
          Number.isSafeInteger(v.opening_cash_cents),
        'Parameter Cash Flow Forecast tidak valid',
      );
      const opening = Number(v.opening_cash_cents);
      const receipts = Number(v.expected_receipts_cents || 0);
      const apPay = Number(v.expected_ap_payments_cents || 0);
      const projComm = Number(v.project_commitments_cents || 0);
      const payroll = Number(v.payroll_obligations_cents || 0);
      const tax = Number(v.tax_obligations_cents || 0);
      const debt = Number(v.debt_service_cents || 0);
      const minBuffer = Number(v.minimum_liquidity_buffer_cents || 0);
      const closing = opening + receipts - apPay - projComm - payroll - tax - debt;
      const shortfall = closing < minBuffer ? 1 : 0;

      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_cash_forecasts(id,tenant_id,legal_entity_id,horizon_kind,bucket_label,bucket_start,bucket_end,opening_cash_cents,expected_receipts_cents,expected_ap_payments_cents,project_commitments_cents,payroll_obligations_cents,tax_obligations_cents,debt_service_cents,projected_closing_cents,minimum_liquidity_buffer_cents,shortfall_flag,generated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              String(v.horizon_kind),
              String(v.bucket_label).trim(),
              v.bucket_start as string,
              v.bucket_end as string,
              opening,
              receipts,
              apPay,
              projComm,
              payroll,
              tax,
              debt,
              closing,
              minBuffer,
              shortfall,
              email,
            ),
        ],
        'rti_finance',
        id,
        'CASH_FORECAST_BUCKET_CREATE',
        { bucket_label: v.bucket_label, projected_closing_cents: closing, shortfall },
      );
      return erpReply({ success: true, id, projected_closing_cents: closing, shortfall: shortfall === 1 }, 201);
    }

    // =========================================================================
    // WP05: PSAK 115 REVENUE RECOGNITION, PROJECT ACCOUNTING & FLEXGUARD (F09, F10, F19)
    // =========================================================================
    if (action === 'allocate_psak115_contract') {
      erpAssert(roleDef.canMake, 'Hanya Accounting/Controller yang dapat mengalokasikan kontrak PSAK 115', 403);
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpId(v.contract_id) &&
          erpId(v.project_id) &&
          erpPositiveCents(v.transaction_price_cents) &&
          erpText(v.policy_reference, 5, 160) &&
          Array.isArray(v.obligations) &&
          v.obligations.length > 0,
        'Parameter kontrak PSAK 115 dan Performance Obligations wajib lengkap',
      );
      const rawObs = v.obligations as Array<Record<string, unknown>>;
      const allocated = allocatePSAK115TransactionPrice(
        Number(v.transaction_price_cents),
        rawObs.map(o => ({
          obligation_code: String(o.obligation_code).trim(),
          title: String(o.title).trim(),
          ssp_cents: Number(o.ssp_cents),
        })),
      );

      const ids: string[] = [];
      const writes = [];
      for (let i = 0; i < allocated.length; i++) {
        const item = allocated[i];
        const raw = rawObs[i];
        const id = crypto.randomUUID();
        ids.push(id);
        writes.push(
          db
            .prepare(
              'INSERT INTO rticore_finance_performance_obligations(id,tenant_id,legal_entity_id,contract_id,project_id,obligation_code,title,revenue_model,satisfaction_method,principal_vs_agent,ssp_cents,allocated_transaction_price_cents,policy_reference,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              v.contract_id as string,
              v.project_id as string,
              item.obligation_code,
              item.title,
              String(raw.revenue_model || 'fixed_price_vapt'),
              String(raw.satisfaction_method || 'point_in_time'),
              String(raw.principal_vs_agent || 'principal'),
              item.ssp_cents,
              item.allocated_transaction_price_cents,
              String(v.policy_reference).trim(),
              email,
            ),
        );
      }

      await erpAtom(a.identity, '1=1', [], writes, 'rti_finance', v.contract_id as string, 'PSAK115_ALLOCATE', {
        transaction_price_cents: v.transaction_price_cents,
        obligations_count: allocated.length,
      });
      return erpReply({ success: true, ids, allocated }, 201);
    }

    if (action === 'approve_psak115_obligation') {
      erpAssert(roleDef.canApprove && erpId(v.id) && erpText(v.review_notes, 12, 500), 'Approval PSAK 115 memerlukan Approver independen dan catatan', 403);
      const ob = await db
        .prepare('SELECT id, created_by, status, allocated_transaction_price_cents FROM rticore_finance_performance_obligations WHERE tenant_id=? AND id=?')
        .bind(TENANT, v.id as string)
        .first<{ id: string; created_by: string; status: string; allocated_transaction_price_cents:number }>();
      erpAssert(ob && ob.status === 'draft', 'Performance Obligation tidak berstatus draft', 409);
      erpAssert(validateFinanceApprovalAuthority({makerEmail:ob.created_by,approverEmail:email,approverRole:financeRole,customApprovalLimitCents:customLimitCents,transactionAmountCents:Number(ob.allocated_transaction_price_cents)}).ok,'Approval PSAK115 harus independen dan dalam limit',403);
      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_finance_performance_obligations WHERE tenant_id=? AND id=? AND status='draft')",
        [TENANT, ob.id],
        [
          db
            .prepare("UPDATE rticore_finance_performance_obligations SET status='approved', approved_by=?, review_notes=? WHERE tenant_id=? AND id=?")
            .bind(email, v.review_notes as string, TENANT, ob.id),
        ],
        'rti_finance',
        ob.id,
        'PSAK115_OBLIGATION_APPROVE',
        {},
      );
      return erpReply({ success: true });
    }

    if (action === 'recognize_psak115_revenue') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpId(v.obligation_id) &&
          erpPeriod(v.period_code) &&
          erpPositiveCents(v.recognized_cents) &&
          ['bast_milestone', 'timesheet_approved', 'monthly_service_report', 'flexguard_debit', 'license_delivery', 'expiry_policy'].includes(String(v.evidence_kind)) &&
          erpText(v.evidence_source_id, 3, 120),
        'Parameter pengakuan pendapatan PSAK 115 dan evidence wajib lengkap',
      );
      const ob = await db
        .prepare(
          'SELECT id, status, allocated_transaction_price_cents, recognized_to_date_cents, billed_to_date_cents, created_by FROM rticore_finance_performance_obligations WHERE tenant_id=? AND id=?',
        )
        .bind(TENANT, v.obligation_id as string)
        .first<{
          id: string;
          status: string;
          allocated_transaction_price_cents: number;
          recognized_to_date_cents: number;
          billed_to_date_cents: number;
          created_by: string;
        }>();
      erpAssert(ob && ob.status === 'approved', 'Performance Obligation harus berstatus approved sebelum pengakuan pendapatan', 409);

      const recognitionAuth = validateFinanceApprovalAuthority({ makerEmail: ob.created_by, approverEmail: email, approverRole: financeRole, customApprovalLimitCents: customLimitCents, transactionAmountCents: Number(v.recognized_cents) });
      erpAssert(recognitionAuth.ok, 'Pengakuan pendapatan memerlukan approval independen dalam limit', 403);
      const newRecognizedTotal = Number(ob.recognized_to_date_cents) + Number(v.recognized_cents);
      erpAssert(
        newRecognizedTotal <= Number(ob.allocated_transaction_price_cents),
        'PSAK115_OVER_RECOGNITION: Kumulatif pengakuan pendapatan melebihi harga transaksi yang dialokasikan',
        422,
      );

      const pos = computeContractRevenuePosition({
        contractValueCents: Number(ob.allocated_transaction_price_cents),
        billedToDateCents: Number(v.billed_to_date_cents ?? ob.billed_to_date_cents),
        cashCollectedCents: 0,
        recognizedRevenueCents: newRecognizedTotal,
      });

      const schedId = crypto.randomUUID();
      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_finance_performance_obligations WHERE tenant_id=? AND legal_entity_id=? AND id=? AND status='approved' AND recognized_to_date_cents=? AND billed_to_date_cents=? AND allocated_transaction_price_cents=?)",
        [TENANT, legalEntityId, ob.id, Number(ob.recognized_to_date_cents), Number(ob.billed_to_date_cents), Number(ob.allocated_transaction_price_cents)],
        [
          db
            .prepare(
              "INSERT INTO rticore_finance_revenue_schedules(id,tenant_id,legal_entity_id,obligation_id,period_code,planned_cents,recognized_cents,evidence_kind,evidence_source_id,evidence_document_id,status,prepared_by,approved_by,recognized_at) VALUES(?,?,?,?,?,?,?,?,?,?,'recognized',?,?,CURRENT_TIMESTAMP)",
            )
            .bind(
              schedId,
              TENANT,
              v.legal_entity_id as string,
              ob.id,
              v.period_code as string,
              Number(v.recognized_cents),
              Number(v.recognized_cents),
              String(v.evidence_kind),
              String(v.evidence_source_id).trim(),
              (v.evidence_document_id as string) || null,
              ob.created_by,
              email,
            ),
          db
            .prepare(
              'UPDATE rticore_finance_performance_obligations SET recognized_to_date_cents=?, billed_to_date_cents=?, contract_asset_cents=?, contract_liability_cents=? WHERE tenant_id=? AND id=?',
            )
            .bind(
              newRecognizedTotal,
              pos.billedToDateCents,
              pos.contractAssetCents,
              pos.contractLiabilityCents,
              TENANT,
              ob.id,
            ),
        ],
        'rti_finance',
        schedId,
        'PSAK115_REVENUE_RECOGNIZE',
        { obligation_id: ob.id, recognized_cents: v.recognized_cents, position: pos },
      );
      return erpReply({ success: true, id: schedId, position: pos }, 201);
    }

    if (action === 'record_project_cost_entry') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpId(v.project_id) &&
          erpPeriod(v.period_code) &&
          ['labor_timesheet', 'external_consultant', 'software_license', 'hardware', 'travel_expense', 'procurement_po', 'allocated_overhead'].includes(String(v.cost_bucket)) &&
          ['psa_timesheet', 'ap_invoice', 'expense_claim', 'payroll_allocation', 'inventory_issue', 'overhead_rule'].includes(String(v.source_domain)) &&
          erpText(v.source_record_id, 3, 120) &&
          erpPositiveCents(v.amount_cents),
        'Parameter Project Cost Ledger tidak valid',
      );
      const id = crypto.randomUUID();
      const isCommitted = v.is_committed === true ? 1 : 0;
      const isActual = isCommitted === 1 ? 0 : 1;
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_project_cost_ledger(id,tenant_id,legal_entity_id,project_id,period_code,cost_bucket,source_domain,source_record_id,amount_cents,is_committed,is_actual,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              v.project_id as string,
              v.period_code as string,
              String(v.cost_bucket),
              String(v.source_domain),
              String(v.source_record_id).trim(),
              Number(v.amount_cents),
              isCommitted,
              isActual,
              email,
            ),
        ],
        'rti_finance',
        id,
        'PROJECT_COST_RECORD',
        { project_id: v.project_id, cost_bucket: v.cost_bucket, amount_cents: v.amount_cents },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'compute_project_snapshot') {
      erpAssert(
        erpId(v.legal_entity_id) && erpId(v.project_id) && erpPeriod(v.period_code),
        'Project ID, Legal Entity, dan Periode wajib untuk Project Financial Snapshot',
      );
      const metrics = computeProjectProfitabilityMetrics({
        contractValueCents: Number(v.contract_value_cents || 0),
        approvedBudgetCents: Number(v.approved_budget_cents || 0),
        recognizedRevenueCents: Number(v.recognized_revenue_cents || 0),
        billedAmountCents: Number(v.billed_amount_cents || 0),
        cashCollectedCents: Number(v.cash_collected_cents || 0),
        directCostCents: Number(v.direct_cost_cents || 0),
        indirectCostCents: Number(v.indirect_cost_cents || 0),
        committedCostCents: Number(v.committed_cost_cents || 0),
        estimateToCompleteCents: Number(v.estimate_to_complete_cents || 0),
        isCloseCertified: v.is_close_certified === true,
      });

      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_project_snapshots(id,tenant_id,legal_entity_id,project_id,period_code,approved_budget_cents,contract_value_cents,recognized_revenue_cents,billed_amount_cents,cash_collected_cents,direct_cost_cents,indirect_cost_cents,committed_cost_cents,estimate_to_complete_cents,estimate_at_completion_cents,gross_profit_cents,gross_margin_bps,budget_variance_cents,certification_status,generated_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              v.project_id as string,
              v.period_code as string,
              metrics.approvedBudgetCents,
              metrics.contractValueCents,
              metrics.recognizedRevenueCents,
              metrics.billedAmountCents,
              metrics.cashCollectedCents,
              metrics.directCostCents,
              metrics.indirectCostCents,
              metrics.committedCostCents,
              metrics.estimateToCompleteCents,
              metrics.estimateAtCompletionCents,
              metrics.grossProfitCents,
              metrics.grossMarginBps,
              metrics.budgetVarianceCents,
              metrics.isCloseCertified ? 'reconciled' : 'provisional',
              email,
            ),
        ],
        'rti_finance',
        id,
        'PROJECT_SNAPSHOT_GENERATE',
        { project_id: v.project_id, gross_margin_bps: metrics.grossMarginBps, status: metrics.statusLabel },
      );
      return erpReply({ success: true, id, metrics }, 201);
    }

    if (action === 'value_flexguard_event') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpId(v.wallet_id) &&
          erpId(v.flexguard_event_id) &&
          erpPositiveCents(v.unit_rate_cents) &&
          erpText(v.accounting_policy_ref, 5, 120),
        'Parameter valuasi moneter FlexGuard tidak lengkap',
      );
      const fgEv = await db
        .prepare('SELECT id, wallet_id, kind, units FROM rticore_flexguard_events WHERE tenant_id=? AND id=? AND wallet_id=?')
        .bind(TENANT, v.flexguard_event_id as string, v.wallet_id as string)
        .first<{ id: string; wallet_id: string; kind: string; units: number }>();
      erpAssert(fgEv, 'Event FlexGuard tidak ditemukan pada wallet tersebut', 404);

      const units = Number(fgEv.units);
      const rateCents = Number(v.unit_rate_cents);
      const amountCents = units * rateCents;
      const isPurchase = ['ISSUE', 'TOPUP'].includes(fgEv.kind);
      const isConsumption = ['DEBIT', 'EXPIRY'].includes(fgEv.kind);
      const liabilityDelta = isPurchase ? amountCents : isConsumption ? -amountCents : 0;
      const revenueRecognized = isConsumption ? amountCents : 0;

      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_flexguard_valuations(id,tenant_id,legal_entity_id,wallet_id,flexguard_event_id,event_kind,units,unit_rate_cents,monetary_amount_cents,liability_delta_cents,revenue_recognized_cents,accounting_policy_ref,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              fgEv.wallet_id,
              fgEv.id,
              fgEv.kind,
              units,
              rateCents,
              amountCents,
              liabilityDelta,
              revenueRecognized,
              String(v.accounting_policy_ref).trim(),
              email,
            ),
        ],
        'rti_finance',
        id,
        'FLEXGUARD_MONETARY_VALUATION',
        { event_id: fgEv.id, kind: fgEv.kind, monetary_amount_cents: amountCents, revenue_recognized_cents: revenueRecognized },
      );
      return erpReply({
        success: true,
        id,
        monetary_amount_cents: amountCents,
        liability_delta_cents: liabilityDelta,
        revenue_recognized_cents: revenueRecognized,
      }, 201);
    }

    // =========================================================================
    // WP06: CORPORATE FINANCE — BUDGET, FP&A, EXPENSE, PAYROLL, TAX, ASSETS & LICENSES (F12-F18)
    // =========================================================================
    if (action === 'create_enterprise_budget') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          Number.isSafeInteger(v.fiscal_year) &&
          erpPeriod(v.period_code) &&
          ['revenue', 'opex', 'capex', 'project', 'procurement', 'human_capital', 'marketing', 'cash_flow'].includes(String(v.budget_type)) &&
          erpId(v.account_id) &&
          erpPositiveCents(v.original_budget_cents),
        'Parameter Enterprise Budget tidak lengkap',
      );
      const id = crypto.randomUUID();
      const orig = Number(v.original_budget_cents);
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_budgets(id,tenant_id,legal_entity_id,fiscal_year,period_code,budget_type,control_mode,business_unit_id,department_id,cost_center_id,profit_center_id,project_id,service_line,account_id,original_budget_cents,current_approved_cents,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              Number(v.fiscal_year),
              v.period_code as string,
              String(v.budget_type),
              String(v.control_mode || 'hard'),
              (v.business_unit_id as string) || null,
              (v.department_id as string) || null,
              (v.cost_center_id as string) || null,
              (v.profit_center_id as string) || null,
              (v.project_id as string) || null,
              (v.service_line as string) || null,
              v.account_id as string,
              orig,
              orig,
              email,
            ),
        ],
        'rti_finance',
        id,
        'ENTERPRISE_BUDGET_CREATE',
        { budget_type: v.budget_type, original_budget_cents: orig },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'consume_or_reserve_budget') {
      erpAssert(erpId(v.budget_id) && erpPositiveCents(v.amount_cents), 'Budget ID dan nominal wajib');
      const b = await db
        .prepare(
          'SELECT id, control_mode, current_approved_cents, reserved_cents, committed_cents, actual_realized_cents, overrun_approved_by FROM rticore_finance_budgets WHERE tenant_id=? AND id=?',
        )
        .bind(TENANT, v.budget_id as string)
        .first<{
          id: string;
          control_mode: 'soft' | 'hard';
          current_approved_cents: number;
          reserved_cents: number;
          committed_cents: number;
          actual_realized_cents: number;
          overrun_approved_by: string | null;
        }>();
      erpAssert(b, 'Budget tidak ditemukan', 404);

      const delta = Number(v.amount_cents);
      const nextUsed = Number(b.reserved_cents) + Number(b.committed_cents) + Number(b.actual_realized_cents) + delta;
      if (b.control_mode === 'hard' && !b.overrun_approved_by && nextUsed > Number(b.current_approved_cents)) {
        throw new ERPError(
          `FIN_HARD_BUDGET_LIMIT_EXCEEDED: Penggunaan anggaran (${nextUsed} sen) melebihi pagu (${b.current_approved_cents} sen). Diperlukan Budget Overrun Approval.`,
          422,
        );
      }

      const kind = String(v.consumption_kind || 'reserve');
      const col = kind === 'commit' ? 'committed_cents' : kind === 'actual' ? 'actual_realized_cents' : 'reserved_cents';
      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_finance_budgets WHERE tenant_id=? AND legal_entity_id=? AND id=? AND reserved_cents=? AND committed_cents=? AND actual_realized_cents=? AND current_approved_cents=? AND control_mode=? AND coalesce(overrun_approved_by,'')=?)",
        [TENANT, legalEntityId, b.id, Number(b.reserved_cents), Number(b.committed_cents), Number(b.actual_realized_cents), Number(b.current_approved_cents), b.control_mode, b.overrun_approved_by || ''],
        [
          db
            .prepare(`UPDATE rticore_finance_budgets SET ${col} = ${col} + ? WHERE tenant_id=? AND id=?`)
            .bind(delta, TENANT, b.id),
        ],
        'rti_finance',
        b.id,
        'BUDGET_CONSUME',
        { kind, delta, softWarning: nextUsed > Number(b.current_approved_cents) },
      );
      return erpReply({
        success: true,
        remainingBudgetCents: Number(b.current_approved_cents) - nextUsed,
        softLimitWarning: nextUsed > Number(b.current_approved_cents),
      });
    }

    if (action === 'submit_expense_claim') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpText(v.claim_number, 3, 60) &&
          ['reimbursement', 'cash_advance', 'advance_settlement'].includes(String(v.claim_kind || 'reimbursement')) &&
          ['travel', 'accommodation', 'client_engagement', 'certification_exam', 'project_supplies', 'other'].includes(String(v.category || 'travel')) &&
          erpPeriod(v.period_code) &&
          erpPositiveCents(v.amount_cents) &&
          erpId(v.evidence_document_id) &&
          erpText(v.description, 12, 500),
        'Klaim biaya karyawan wajib menyertakan dokumen bukti asli dan deskripsi minimal 12 karakter',
      );
      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_expense_claims(id,tenant_id,legal_entity_id,claim_number,employee_email,claim_kind,category,project_id,cost_center_id,period_code,amount_cents,evidence_document_id,description) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              String(v.claim_number).trim(),
              email,
              String(v.claim_kind || 'reimbursement'),
              String(v.category || 'travel'),
              (v.project_id as string) || null,
              (v.cost_center_id as string) || null,
              v.period_code as string,
              Number(v.amount_cents),
              v.evidence_document_id as string,
              String(v.description).trim(),
            ),
        ],
        'rti_finance',
        id,
        'EXPENSE_CLAIM_SUBMIT',
        { claim_number: v.claim_number, amount_cents: v.amount_cents },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'review_expense_claim') {
      erpAssert(roleDef.canApprove && erpId(v.id) && erpText(v.review_notes, 12, 500), 'Approval klaim biaya wajib Approver independen', 403);
      const claim = await db
        .prepare('SELECT id, employee_email, status, amount_cents FROM rticore_finance_expense_claims WHERE tenant_id=? AND id=?')
        .bind(TENANT, v.id as string)
        .first<{ id: string; employee_email: string; status: string; amount_cents: number }>();
      erpAssert(claim && claim.status === 'submitted', 'Klaim tidak ditemukan atau sudah direview', 409);
      const claimAuth = validateFinanceApprovalAuthority({makerEmail: claim.employee_email, approverEmail: email, approverRole: financeRole, customApprovalLimitCents: customLimitCents, transactionAmountCents: Number(claim.amount_cents)});
      erpAssert(claimAuth.ok, 'Approval klaim harus independen dan dalam limit', 403);
      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_finance_expense_claims WHERE tenant_id=? AND id=? AND status='submitted')",
        [TENANT, claim.id],
        [
          db
            .prepare("UPDATE rticore_finance_expense_claims SET status=?, version=version+1, reviewed_by=?, review_notes=? WHERE tenant_id=? AND id=?")
            .bind(v.approve === false ? 'rejected' : 'approved', email, v.review_notes as string, TENANT, claim.id),
        ],
        'rti_finance',
        claim.id,
        'EXPENSE_CLAIM_REVIEW',
        { approved: v.approve !== false },
      );
      return erpReply({ success: true });
    }

    if (action === 'create_payroll_batch') {
      erpAssert(
        ['human_capital_officer', 'accounting_officer', 'financial_controller', 'cfo'].includes(financeRole),
        'Payroll Accounting Batch hanya dapat dibuat oleh Human Capital atau Accounting/Controller',
        403,
      );
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpPeriod(v.period_code) &&
          erpText(v.batch_number, 3, 60) &&
          Number.isSafeInteger(v.headcount) &&
          Number(v.headcount) > 0 &&
          erpPositiveCents(v.gross_salary_cents),
        'Parameter Payroll Accounting Batch tidak valid',
      );
      const gross = Number(v.gross_salary_cents);
      const allow = Number(v.allowances_cents || 0);
      const bpjs = Number(v.employer_bpjs_cents || 0);
      const pph21 = Number(v.pph21_withheld_cents || 0);
      const deduct = Number(v.employee_deductions_cents || 0);
      const netTakeHome = gross + allow - pph21 - deduct;
      const totalEmployerCost = gross + allow + bpjs;
      const projAlloc = Number(v.project_allocated_cents ?? Math.round(totalEmployerCost * 0.6));
      const opexAlloc = totalEmployerCost - projAlloc;

      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_payroll_batches(id,tenant_id,legal_entity_id,period_code,batch_number,headcount,gross_salary_cents,allowances_cents,employer_bpjs_cents,pph21_withheld_cents,employee_deductions_cents,net_take_home_cents,project_allocated_cents,opex_allocated_cents,prepared_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              v.period_code as string,
              String(v.batch_number).trim(),
              Number(v.headcount),
              gross,
              allow,
              bpjs,
              pph21,
              deduct,
              netTakeHome,
              projAlloc,
              opexAlloc,
              email,
            ),
        ],
        'rti_finance',
        id,
        'PAYROLL_BATCH_CREATE',
        { batch_number: v.batch_number, net_take_home_cents: netTakeHome },
      );
      return erpReply({ success: true, id, net_take_home_cents: netTakeHome, totalEmployerCostCents: totalEmployerCost }, 201);
    }

    if (action === 'create_tax_rule') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpText(v.tax_code, 2, 40) &&
          ['PPN', 'PPH21', 'PPH22', 'PPH23', 'PPH25', 'PPH26', 'PPH4_2'].includes(String(v.tax_type)) &&
          erpText(v.transaction_classification, 3, 120) &&
          erpText(v.legal_basis, 6, 200) &&
          Number.isSafeInteger(v.rate_bps) &&
          Number(v.rate_bps) >= 0 &&
          Number(v.rate_bps) <= 10000 &&
          erpId(v.tax_account_id) &&
          erpDate(v.effective_from),
        'Parameter Tax Rule (PPN/PPh) tidak valid',
      );
      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_tax_rules(id,tenant_id,legal_entity_id,tax_code,tax_type,transaction_classification,legal_basis,rate_bps,tax_base_ratio_bps,is_withholding,is_exempt,tax_account_id,effective_from,effective_to,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              String(v.tax_code).trim(),
              String(v.tax_type),
              String(v.transaction_classification).trim(),
              String(v.legal_basis).trim(),
              Number(v.rate_bps),
              Number(v.tax_base_ratio_bps || 10000),
              v.is_withholding ? 1 : 0,
              v.is_exempt ? 1 : 0,
              v.tax_account_id as string,
              v.effective_from as string,
              (v.effective_to as string) || null,
              email,
            ),
        ],
        'rti_finance',
        id,
        'TAX_RULE_CREATE',
        { tax_code: v.tax_code, tax_type: v.tax_type, rate_bps: v.rate_bps },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'approve_tax_rule') {
      erpAssert(roleDef.canApprove && erpId(v.id), 'Approval Tax Rule memerlukan Approver independen', 403);
      const tr = await db
        .prepare('SELECT id, created_by, status FROM rticore_finance_tax_rules WHERE tenant_id=? AND id=?')
        .bind(TENANT, v.id as string)
        .first<{ id: string; created_by: string; status: string }>();
      erpAssert(tr && tr.status === 'draft', 'Tax Rule tidak berstatus draft', 409);
      erpAssert(tr.created_by.toLowerCase() !== email.toLowerCase(), 'Maker dilarang menyetujui Tax Rule sendiri', 403);
      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_finance_tax_rules WHERE tenant_id=? AND id=? AND status='draft')",
        [TENANT, tr.id],
        [
          db
            .prepare("UPDATE rticore_finance_tax_rules SET status='approved', approved_by=? WHERE tenant_id=? AND id=?")
            .bind(email, TENANT, tr.id),
        ],
        'rti_finance',
        tr.id,
        'TAX_RULE_APPROVE',
        {},
      );
      return erpReply({ success: true });
    }

    if (action === 'record_tax_transaction') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpPeriod(v.period_code) &&
          erpId(v.tax_rule_id) &&
          erpText(v.tax_document_number, 3, 80) &&
          erpText(v.counterparty_name, 3, 160) &&
          erpText(v.counterparty_npwp, 10, 30) &&
          erpPositiveCents(v.gross_amount_cents) &&
          erpDate(v.transaction_date),
        'Parameter transaksi pajak (Faktur Pajak / Bukti Potong) tidak lengkap',
      );
      const ruleRow = await db
        .prepare('SELECT * FROM rticore_finance_tax_rules WHERE tenant_id=? AND id=?')
        .bind(TENANT, v.tax_rule_id as string)
        .first<{
          id: string;
          tax_code: string;
          tax_type: TaxRuleConfig['tax_type'];
          rate_bps: number;
          tax_base_ratio_bps: number;
          is_withholding: number;
          is_exempt: number;
          effective_from: string;
          effective_to: string | null;
          status: 'draft' | 'approved' | 'superseded';
        }>();
      erpAssert(ruleRow, 'Tax Rule tidak ditemukan', 404);

      const calc = calculateConfigurableTax({
        grossAmountCents: Number(v.gross_amount_cents),
        transactionDate: v.transaction_date as string,
        rule: {
          ...ruleRow,
          is_withholding: Number(ruleRow.is_withholding) === 1,
          is_exempt: Number(ruleRow.is_exempt) === 1,
        },
      });

      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_tax_transactions(id,tenant_id,legal_entity_id,period_code,tax_rule_id,tax_type,tax_document_number,source_type,source_id,counterparty_name,counterparty_npwp,tax_base_cents,tax_amount_cents,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              v.period_code as string,
              ruleRow.id,
              ruleRow.tax_type,
              String(v.tax_document_number).trim(),
              String(v.source_type || 'ar_invoice'),
              String(v.source_id || id),
              String(v.counterparty_name).trim(),
              String(v.counterparty_npwp).trim(),
              calc.taxBaseCents,
              calc.taxAmountCents,
              email,
            ),
        ],
        'rti_finance',
        id,
        'TAX_TRANSACTION_RECORD',
        { tax_type: ruleRow.tax_type, tax_amount_cents: calc.taxAmountCents },
      );
      return erpReply({ success: true, id, calculation: calc }, 201);
    }

    if (action === 'register_fixed_asset') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpText(v.asset_tag, 3, 60) &&
          erpText(v.name, 3, 160) &&
          ['server_hardware', 'security_appliance', 'network_equipment', 'office_equipment', 'intangible_software', 'right_of_use'].includes(String(v.asset_class || 'server_hardware')) &&
          erpDate(v.acquisition_date) &&
          erpPositiveCents(v.acquisition_cost_cents) &&
          Number.isSafeInteger(v.useful_life_months) &&
          Number(v.useful_life_months) >= 1,
        'Parameter registrasi Fixed Asset tidak valid',
      );
      const cost = Number(v.acquisition_cost_cents);
      const salvage = Number(v.salvage_value_cents || 0);
      const accum = Number(v.accumulated_depreciation_cents || 0);
      const nbv = cost - accum;
      const monthlyDepreciationCents = Math.round((cost - salvage) / Number(v.useful_life_months));

      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_fixed_assets(id,tenant_id,legal_entity_id,asset_tag,name,asset_class,acquisition_date,capitalization_date,acquisition_cost_cents,salvage_value_cents,useful_life_months,depreciation_method,accumulated_depreciation_cents,net_book_value_cents,custodian_email,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              String(v.asset_tag).trim(),
              String(v.name).trim(),
              String(v.asset_class || 'server_hardware'),
              v.acquisition_date as string,
              (v.capitalization_date as string) || (v.acquisition_date as string),
              cost,
              salvage,
              Number(v.useful_life_months),
              String(v.depreciation_method || 'straight_line'),
              accum,
              nbv,
              (v.custodian_email as string) || null,
              email,
            ),
        ],
        'rti_finance',
        id,
        'FIXED_ASSET_REGISTER',
        { asset_tag: v.asset_tag, acquisition_cost_cents: cost, monthlyDepreciationCents },
      );
      return erpReply({ success: true, id, net_book_value_cents: nbv, monthlyDepreciationCents }, 201);
    }

    if (action === 'register_license_inventory') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpText(v.sku_code, 3, 60) &&
          erpText(v.product_name, 3, 160) &&
          ['hardware_inventory', 'software_license', 'security_appliance', 'cloud_subscription'].includes(String(v.item_kind || 'software_license')) &&
          Number.isSafeInteger(v.total_seats_units) &&
          Number(v.total_seats_units) > 0 &&
          erpPositiveCents(v.total_prepaid_cost_cents) &&
          erpDate(v.start_date) &&
          erpDate(v.renewal_date),
        'Parameter Inventory & License Accounting tidak valid',
      );
      const totalCost = Number(v.total_prepaid_cost_cents);
      const amortized = Number(v.amortized_cost_cents || 0);
      const remaining = totalCost - amortized;
      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_license_inventory(id,tenant_id,legal_entity_id,sku_code,product_name,item_kind,vendor_id,project_id,customer_id,total_seats_units,assigned_seats_units,total_prepaid_cost_cents,amortized_cost_cents,remaining_book_value_cents,billed_revenue_cents,start_date,renewal_date,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              String(v.sku_code).trim(),
              String(v.product_name).trim(),
              String(v.item_kind || 'software_license'),
              (v.vendor_id as string) || null,
              (v.project_id as string) || null,
              (v.customer_id as string) || null,
              Number(v.total_seats_units),
              Number(v.assigned_seats_units || 0),
              totalCost,
              amortized,
              remaining,
              Number(v.billed_revenue_cents || 0),
              v.start_date as string,
              v.renewal_date as string,
              email,
            ),
        ],
        'rti_finance',
        id,
        'LICENSE_INVENTORY_REGISTER',
        { sku_code: v.sku_code, total_prepaid_cost_cents: totalCost },
      );
      return erpReply({ success: true, id, remaining_book_value_cents: remaining }, 201);
    }

    // =========================================================================
    // WP07 & WP08: FINANCIAL CLOSING COCKPIT, CONSOLIDATION & ICOFR (F20, F22, F23)
    // =========================================================================
    if (action === 'update_closing_cockpit') {
      erpAssert(erpId(v.period_id) && erpPeriod(v.period_code), 'Period ID dan Period Code wajib');
      erpAssert(!Object.hasOwn(v,'controller_reviewed_by') && !Object.hasOwn(v,'cfo_approved_by'), 'Identitas sign-off hanya dari sesi terautentikasi',403);
      const p = await db.prepare('SELECT period,status FROM rticore_gl_periods WHERE tenant_id=? AND legal_entity_id=? AND id=?').bind(TENANT,legalEntityId,v.period_id).first<{period:string;status:string}>();
      erpAssert(p && p.period===v.period_code && p.status==='open','Periode tidak sesuai atau telah terkunci',409);
      const old = await db.prepare('SELECT close_stage,completed_tasks_count,controller_reviewed_by,cfo_approved_by,checklist_json,reopen_count FROM rticore_finance_period_controls WHERE tenant_id=? AND legal_entity_id=? AND period_id=?').bind(TENANT,legalEntityId,v.period_id).first<CloseState & {checklist_json:string;reopen_count:number}>();
      const next = nextFinanceClose(old,v.close_stage,v.completed_tasks_count,email,financeRole);
      if(!next.ok)throw new ERPError(next.message,next.status);
      const state=next.state;
      const known=FINANCIAL_CLOSING_17_CHECKLIST.map(x=>x.code);
      const provided=Array.isArray(v.completed_task_codes)?v.completed_task_codes:[];
      let checklistJson=old?.checklist_json||'[]';
      if(state.close_stage==='soft_close'||state.close_stage==='under_review'){
        erpAssert(provided.length===state.completed_tasks_count && new Set(provided).size===provided.length && provided.every(x=>known.some(k=>k===x)), 'Kode checklist selesai wajib valid dan unik',422);
        checklistJson=JSON.stringify(provided);
      }else{
        const saved:unknown=JSON.parse(checklistJson);
        erpAssert(Array.isArray(saved)&&saved.length===17&&new Set(saved).size===17&&known.every(k=>saved.includes(k)),'Checklist Controller belum tersertifikasi',409);
      }
      const guard=old
        ? "EXISTS(SELECT 1 FROM rticore_finance_period_controls WHERE tenant_id=? AND legal_entity_id=? AND period_id=? AND close_stage=? AND completed_tasks_count=? AND checklist_json=? AND reopen_count=? AND coalesce(controller_reviewed_by,'')=? AND coalesce(cfo_approved_by,'')=?)"
        : 'NOT EXISTS(SELECT 1 FROM rticore_finance_period_controls WHERE tenant_id=? AND period_id=?)';
      const args=old?[TENANT,legalEntityId,v.period_id,old.close_stage,old.completed_tasks_count,old.checklist_json,old.reopen_count,old.controller_reviewed_by||'',old.cfo_approved_by||'']:[TENANT,v.period_id];
      await erpAtom(a.identity,guard,args,[
        db.prepare("INSERT INTO rticore_finance_period_controls(tenant_id,period_id,legal_entity_id,period_code,period_type,close_stage,checklist_json,completed_tasks_count,controller_reviewed_by,cfo_approved_by) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,period_id) DO UPDATE SET close_stage=excluded.close_stage,checklist_json=excluded.checklist_json,completed_tasks_count=excluded.completed_tasks_count,controller_reviewed_by=excluded.controller_reviewed_by,cfo_approved_by=excluded.cfo_approved_by,updated_at=CURRENT_TIMESTAMP")
          .bind(TENANT,v.period_id,legalEntityId,v.period_code,'monthly',state.close_stage,checklistJson,state.completed_tasks_count,state.controller_reviewed_by,state.cfo_approved_by)
      ],'rti_finance',v.period_id,'CLOSING_COCKPIT_UPDATE',{close_stage:state.close_stage,completed_tasks_count:state.completed_tasks_count});
      return erpReply({success:true,close_stage:state.close_stage});
    }

    if (action === 'reopen_closed_period') {
      erpAssert(
        financeRole === 'cfo',
        'Reopening periode yang sudah ditutup hanya diizinkan untuk CFO',
        403,
      );
      erpAssert(
        erpId(v.period_id) && erpText(v.reopen_reason, 15, 500),
        'Reopening periode wajib menyertakan alasan perubahan minimal 15 karakter',
      );
      const curr = await db
        .prepare('SELECT period_id, close_stage, reopen_count FROM rticore_finance_period_controls WHERE tenant_id=? AND legal_entity_id=? AND period_id=?')
        .bind(TENANT, legalEntityId, v.period_id as string)
        .first<{ period_id: string; close_stage: string; reopen_count: number }>();
      erpAssert(curr, 'Kontrol periode tidak ditemukan', 404);
      erpAssert(['approved','hard_close'].includes(curr.close_stage),'Periode belum ditutup',409);

      await erpAtom(
        a.identity,
        "EXISTS(SELECT 1 FROM rticore_finance_period_controls WHERE tenant_id=? AND legal_entity_id=? AND period_id=? AND close_stage=? AND reopen_count=?)",
        [TENANT,legalEntityId,curr.period_id,curr.close_stage,curr.reopen_count],
        [
          db
            .prepare(
              "UPDATE rticore_finance_period_controls SET close_stage='soft_close', controller_reviewed_by=NULL, cfo_approved_by=NULL, completed_tasks_count=0, checklist_json='[]', reopen_count=reopen_count+1, last_reopen_reason=?, last_reopened_by=?, updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND legal_entity_id=? AND period_id=? AND close_stage=? AND reopen_count=?",
            )
            .bind(String(v.reopen_reason).trim(), email, TENANT, legalEntityId, curr.period_id, curr.close_stage, curr.reopen_count),
        ],
        'rti_finance',
        curr.period_id,
        'PERIOD_REOPEN_AUTHORIZED',
        { reason: v.reopen_reason, reopen_count: Number(curr.reopen_count) + 1 },
      );
      return erpReply({ success: true, close_stage: 'soft_close', reopen_count: Number(curr.reopen_count) + 1 });
    }

    if (action === 'record_intercompany_elimination') {
      erpAssert(
        erpPeriod(v.period_code) &&
          erpId(v.source_entity_id) &&
          erpId(v.counterparty_entity_id) &&
          v.source_entity_id !== v.counterparty_entity_id &&
          erpPositiveCents(v.amount_cents),
        'Parameter eliminasi intercompany tidak valid atau entitas sama',
      );
      const amt = Number(v.amount_cents);
      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              "INSERT INTO rticore_finance_intercompany_eliminations(id,tenant_id,period_code,source_entity_id,counterparty_entity_id,elimination_kind,source_amount_cents,counterparty_amount_cents,elimination_amount_cents,status,prepared_by) VALUES(?,?,?,?,?,?,?,?,?,'eliminated',?)",
            )
            .bind(
              id,
              TENANT,
              v.period_code as string,
              v.source_entity_id as string,
              v.counterparty_entity_id as string,
              String(v.elimination_kind || 'intercompany_revenue_expense'),
              amt,
              amt,
              amt,
              email,
            ),
        ],
        'rti_finance',
        id,
        'INTERCOMPANY_ELIMINATION',
        { source_entity_id: v.source_entity_id, counterparty_entity_id: v.counterparty_entity_id, amount_cents: amt },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'register_icofr_control') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpText(v.control_code, 3, 40) &&
          erpText(v.risk_description, 12, 500) &&
          erpText(v.control_objective, 12, 500) &&
          erpText(v.control_owner_email, 5, 160),
        'Parameter ICOFR Risk & Control Matrix tidak lengkap',
      );
      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_icofr_controls(id,tenant_id,legal_entity_id,control_code,coso_component,control_category,risk_description,control_objective,control_owner_email,frequency,tod_status,toe_status) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              String(v.control_code).trim(),
              String(v.coso_component || 'control_activities'),
              String(v.control_category || 'it_application'),
              String(v.risk_description).trim(),
              String(v.control_objective).trim(),
              String(v.control_owner_email).trim().toLowerCase(),
              String(v.frequency || 'continuous'),
              String(v.tod_status || 'effective'),
              String(v.toe_status || 'effective'),
            ),
        ],
        'rti_finance',
        id,
        'ICOFR_CONTROL_REGISTER',
        { control_code: v.control_code },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'log_financial_exception') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          ICOFR_15_AUTOMATED_CONTROLS.includes(v.exception_kind as (typeof ICOFR_15_AUTOMATED_CONTROLS)[number]) &&
          ['low', 'medium', 'high', 'critical'].includes(String(v.severity || 'high')) &&
          erpText(v.description, 12, 500) &&
          erpText(v.responsible_owner_email, 5, 160) &&
          erpDate(v.due_date),
        'Parameter Financial Exception tidak lengkap',
      );
      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_exceptions(id,tenant_id,legal_entity_id,exception_kind,severity,source_domain,source_record_id,description,responsible_owner_email,due_date,evidence_reference) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              String(v.exception_kind),
              String(v.severity || 'high'),
              String(v.source_domain || 'general_ledger'),
              String(v.source_record_id || id),
              String(v.description).trim(),
              String(v.responsible_owner_email).trim().toLowerCase(),
              v.due_date as string,
              (v.evidence_reference as string) || null,
            ),
        ],
        'rti_finance',
        id,
        'ICOFR_EXCEPTION_LOG',
        { exception_kind: v.exception_kind, severity: v.severity },
      );
      return erpReply({ success: true, id }, 201);
    }

    if (action === 'record_reconciliation') {
      erpAssert(
        erpId(v.legal_entity_id) &&
          erpPeriod(v.period_code) &&
          Number.isSafeInteger(v.source_balance_cents) &&
          Number.isSafeInteger(v.target_gl_balance_cents) &&
          erpText(v.notes, 12, 500),
        'Parameter rekonsiliasi subledger-ke-GL tidak lengkap',
      );
      const src = Number(v.source_balance_cents);
      const gl = Number(v.target_gl_balance_cents);
      const variance = src - gl;
      const status = variance === 0 ? 'matched' : 'exception';
      const id = crypto.randomUUID();
      await erpAtom(
        a.identity,
        '1=1',
        [],
        [
          db
            .prepare(
              'INSERT INTO rticore_finance_reconciliations(id,tenant_id,legal_entity_id,period_code,reconciliation_kind,source_balance_cents,target_gl_balance_cents,variance_cents,status,notes,prepared_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
            )
            .bind(
              id,
              TENANT,
              v.legal_entity_id as string,
              v.period_code as string,
              String(v.reconciliation_kind || 'ar_to_gl'),
              src,
              gl,
              variance,
              status,
              String(v.notes).trim(),
              email,
            ),
        ],
        'rti_finance',
        id,
        'SUBLEDGER_GL_RECONCILE',
        { kind: v.reconciliation_kind, variance_cents: variance, status },
      );
      return erpReply({ success: true, id, variance_cents: variance, status }, 201);
    }

    // =========================================================================
    // WP09: AI FINANCIAL INTELLIGENCE (READ-ONLY DECISION SUPPORT - F24)
    // =========================================================================
    if (action === 'ai_financial_query') {
      // Rule 23: AI is strictly forbidden from posting journals, modifying data,
      // approving payments, or closing accounting periods autonomously.
      if (v.attempt_autonomous_mutation === true) {
        throw new ERPError(
          'AI_AUTONOMOUS_MUTATION_FORBIDDEN: AI Financial Assistant dilarang keras melakukan posting jurnal, mengubah saldo, menyetujui pembayaran, atau menutup periode akuntansi.',
          403,
        );
      }
      erpAssert(erpText(v.query, 4, 600), 'Pertanyaan finansial minimal 4 karakter');
      // Evidence-only local diagnostic: do not pretend that forecasts or an LLM were executed.
      const period = v.period === undefined ? new Date().toISOString().slice(0,7) : v.period;
      erpAssert(erpPeriod(period), 'Periode akuntansi tidak valid', 422);
      const summary = await db.prepare(
        "SELECT count(DISTINCT j.id) AS journal_count,COALESCE(sum(l.debit_cents),0) AS debit_cents,COALESCE(sum(l.credit_cents),0) AS credit_cents FROM rticore_gl_journals j JOIN rticore_gl_periods p ON p.tenant_id=j.tenant_id AND p.legal_entity_id=j.legal_entity_id AND p.id=j.period_id LEFT JOIN rticore_gl_lines l ON l.tenant_id=j.tenant_id AND l.journal_id=j.id WHERE j.tenant_id=? AND j.legal_entity_id=? AND p.period=? AND j.status='posted'"
      ).bind(TENANT,legalEntityId,String(period)).first<{journal_count:number|string;debit_cents:number|string;credit_cents:number|string}>();
      const count=Number(summary?.journal_count??0),debit=Number(summary?.debit_cents??0),credit=Number(summary?.credit_cents??0);
      erpAssert([count,debit,credit].every(Number.isSafeInteger),'Nilai agregat melampaui batas presisi aman',409);
      return erpReply({
        success: true,
        readOnlyGuard: 'ENFORCED_NO_AUTONOMOUS_POSTING_OR_APPROVAL',
        insight: {
          headline: count===0?'Belum ada bukti jurnal posted pada periode ini':'Ringkasan kontrol jurnal posted — '+String(period),
          explanation: count===0?'Tidak ada jurnal posted dalam scope terpilih. Tidak dapat menyimpulkan saldo, margin atau proyeksi kas.':'Diperiksa '+count+' jurnal posted. Selisih debit dan kredit: '+String(debit-credit)+' minor units. Ringkasan ini bukan saldo akun, forecast, atau analisis margin.',
          mode:'local_evidence_only',providerUsed:null,requiresReview:true,
          legalEntityId,period,metrics:{journalCount:count,debitCents:debit,creditCents:credit,varianceCents:debit-credit},
          assumptions:['Hanya jurnal posted pada legal entity dan periode terpilih.', 'Tidak ada panggilan provider AI atau perubahan transaksi.', 'Pertanyaan di luar ringkasan GL memerlukan dataset dan model analisis yang terverifikasi.'],
          traceableSources:['rticore_gl_journals','rticore_gl_periods','rticore_gl_lines'],
        },
      });
    }

    throw new ERPError(`Aksi RTI Finance '${action}' tidak dikenali`, 422);
  } catch (e) {
    return erpError(e);
  }
}
