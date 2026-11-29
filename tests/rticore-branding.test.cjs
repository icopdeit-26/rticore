const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Check visible and newly generated copy. Historical migrations, AAD and route identifiers stay stable.
const surfaces = [
  "src/app/layout.tsx",
  "src/app/page.tsx",
  "src/app/login/page.tsx",
  "src/components/layout/Navbar.tsx",
  "src/components/layout/Sidebar.tsx",
  "src/components/layout/AppShell.tsx",
  "src/components/layout/MobileNav.tsx",
  "src/components/auth/LoginSessionStatus.tsx",
  "src/components/erp/ERPDesk.tsx",
  "src/app/boq/page.tsx",
  "src/app/boq/users/page.tsx",
  "src/app/scoping/page.tsx",
  "src/app/sales/executive/page.tsx",
  "src/app/sales/documents/page.tsx",
  "src/app/sales/forecast/page.tsx",
  "src/app/sales/leads/page.tsx",
  "src/app/sales/pipeline/page.tsx",
  "src/app/sales/procurement/page.tsx",
  "src/app/sales/submission/page.tsx",
  "src/app/sales/activities/page.tsx",
  "src/app/customers/page.tsx",
  "src/app/partners/page.tsx",
  "src/app/post-po/page.tsx",
  "src/app/reports/page.tsx",
  "src/app/settings/ai/page.tsx",
  "src/app/settings/option-registry/page.tsx",
  "src/components/admin/SystemSettings.tsx",
  "src/components/ai/AIWorkbench.tsx",
  "src/components/quotation/QuotationDocument.tsx",
  "src/components/sales/CommercialUI.tsx",
  "src/components/sales/ProposalWorkspace.tsx",
  "src/lib/ai-engine.ts",
  "src/lib/ai-workspace-identity.ts",
  "src/lib/boq-xlsx.ts",
  "src/lib/post-po-documents.ts",
  "src/lib/quotation-docx.ts",
  "src/lib/sales-loss-report.ts",
  "src/app/api/ai/generate/route.ts",
  "src/app/api/sales/quotation/route.ts"
];
const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

for (const file of surfaces) {
  test('RTICORE user-facing branding: ' + file, () => {
    const content = read(file);
    assert.doesNotMatch(content, /DefendIT360|Technotama|\\bINDIA\\b|\\bIndia\\b/);
  });
}

test('Browser title, login and AI assistant consistently identify RTICORE and RTI', () => {
  assert.match(read('src/app/layout.tsx'), /RTICORE — RTI/);
  assert.match(read('src/app/login/page.tsx'), /Login RTICORE/);
  assert.match(read('src/components/layout/Navbar.tsx'), /RTICORE AI Business Assistant/);
  assert.match(read('src/lib/ai-workspace-identity.ts'), /asisten bisnis RTI/);
});

test('White & Gold integration preserves canonical route visibility and customer portal isolation',()=>{
 const dashboard=read('src/app/sales/executive/page.tsx');
 const forecast=read('src/app/sales/forecast/page.tsx');
 const shared=read('src/components/sales/CommercialUI.tsx');
 const shell=read('src/components/layout/AppShell.tsx');
 const sidebar=read('src/components/layout/Sidebar.tsx');
 const navbar=read('src/components/layout/Navbar.tsx');
 assert.match(dashboard,/bg-white/);
 assert.match(dashboard,/bg-amber-50/);
 assert.match(dashboard,/\.filter\(\(\[url\]\)=>canOpenRoute\(data\?\.role,url\)\)/);
 assert.match(dashboard,/\.filter\(\(\[href\]\)=>canOpenRoute\(data\.role,href\)\)/);
 assert.match(dashboard,/FinanceWorkspaceGuide role=\{data\.role\}/);
 assert.match(dashboard,/owner_email:targetOwner,period,amount_idr:Number\(targetAmount\),version:/);
 assert.match(forecast,/from-white via-white to-amber-50/);
 assert.match(forecast,/canOpenRoute\(data\?\.role,url\)/);
 assert.match(forecast,/flow_version:row\.flow_version,forecast_version:row\.forecast_version/);
 assert.match(shared,/bg-amber-800/);
 assert.match(shared,/canOpenRoute\(workspace\.role,url\)/);
 assert.match(shared,/flow_version:data\.deal\.flow_version/);
 assert.match(shell,/const isCustomerPortal=pathname==='\/portal\/flexguard'\|\|pathname==='\/portal\/flexguard\/login'/);
 assert.match(shell,/if\(isLoginPage\|\|isCustomerPortal\|\|\(nativeBusiness&&pathname==='\/'\)\)return/);
 assert.match(shell,/const queueRole=!isCustomerPortal/);
 assert.match(sidebar,/navigationForRole\(role\)/);
 assert.match(sidebar,/bg-amber-100\/70/);
 assert.match(navbar,/aria-controls="rticore-left-sidebar-desktop"/);
});

test('White & Gold commercial controls retain keyboard focus and neutral status semantics', () => {
  const shared = read('src/components/sales/CommercialUI.tsx');
  const input = shared.match(/export const inputStyle='([^']+)'/);
  const button = shared.match(/export const buttonStyle='([^']+)'/);
  assert.ok(input && button);
  for (const token of ['focus:border-amber-600','focus:ring-2','focus:ring-amber-100']) assert.ok(input[1].split(' ').includes(token), token);
  for (const token of ['bg-amber-800','hover:bg-amber-900','focus-visible:outline','focus-visible:outline-2','focus-visible:outline-offset-2','focus-visible:outline-amber-700','disabled:opacity-40']) assert.ok(button[1].split(' ').includes(token), token);
  assert.match(shared, /role="status" className="[^"]*bg-blue-50/);
  assert.match(shared, /<button disabled=\{disabled\} className=\{buttonStyle\}/);
});
