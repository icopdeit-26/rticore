import {configuredRequestOrigin} from './native-session';
import type {D1DB,BoQIdentity} from './boq-auth';
import {TENANT,safeID} from './sales-workflow';
import {atomicSales} from './sales-transactions';
import {operationEvent} from './operations';
import {privateHeaders} from './boq-auth';

export class ERPError extends Error{constructor(message:string,public status=422){super(message);}}
export function erpAssert(condition:unknown,message:string,status=422):asserts condition{if(!condition)throw new ERPError(message,status);}
export const erpReply=(x:unknown,status=200)=>Response.json(x,{status,headers:privateHeaders});
export const erpError=(e:unknown)=>e instanceof ERPError?erpReply({success:false,message:e.message},e.status):
 erpReply({success:false,message:/could not serialize|deadlock detected|constraint|CONFLICT|IMMUTABLE|INVALID|UNBALANCED|OVER_RECEIPT|MATCH|CAPACITY|SCOPE|FOREIGN KEY|UNIQUE/i.test(String(e))
 ?'Transaksi ditolak: referensi, versi, nominal atau pengendalian tidak valid.':'Modul ERP belum siap; periksa migrasi D1 0034–0037.'},/could not serialize|deadlock detected|constraint|CONFLICT|IMMUTABLE|INVALID|UNBALANCED|OVER_RECEIPT|MATCH|CAPACITY|SCOPE|FOREIGN KEY|UNIQUE/i.test(String(e))?409:503);
export const erpId=(x:unknown):x is string=>safeID(x);
export const erpText=(x:unknown,min=3,max=240):x is string=>typeof x==='string'&&x.trim().length>=min&&x.length<=max;
export const erpPositiveCents=(x:unknown):x is number=>Number.isSafeInteger(x)&&Number(x)>0&&Number(x)<900000000000000;
export const erpDate=(x:unknown):x is string=>typeof x==='string'&&/^20\d\d-\d\d-\d\d$/.test(x)&&!Number.isNaN(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
export const erpPeriod=(x:unknown):x is string=>typeof x==='string'&&/^20\d\d-(0[1-9]|1[0-2])$/.test(x);
export function erpOrigin(req:Request){const origin=req.headers.get('origin');if(origin&&origin!==configuredRequestOrigin(req))throw new ERPError('Origin tidak diizinkan',403);}
export async function erpGrant(a:BoQIdentity,capability:string,unitId?:string){
 // Every grant must have a separately approved employee-unit affiliation.
 // Recursively accept grants for the employee's unit or its ancestors.
 const q=await a.db.prepare(`WITH RECURSIVE scoped_units(unit_id) AS (
  SELECT s.unit_id FROM rticore_erp_staff_org s JOIN rticore_erp_org_units start_unit ON start_unit.tenant_id=s.tenant_id AND start_unit.id=s.unit_id AND start_unit.active=1 WHERE s.tenant_id=? AND lower(s.email)=? AND s.status='approved'
  UNION
  SELECT u.parent_id FROM rticore_erp_org_units u JOIN scoped_units x ON x.unit_id=u.id JOIN rticore_erp_org_units parent_unit ON parent_unit.tenant_id=u.tenant_id AND parent_unit.id=u.parent_id AND parent_unit.active=1
   WHERE u.tenant_id=? AND u.active=1 AND u.parent_id IS NOT NULL
 )
 SELECT g.id FROM rticore_erp_capability_grants g JOIN rticore_members m ON lower(m.email)=lower(g.email) JOIN rticore_erp_role_capability_matrix pol ON pol.role=m.role AND pol.capability=g.capability AND pol.allowed=1
 WHERE g.tenant_id=? AND lower(g.email)=? AND g.capability=? AND g.status='approved' AND m.active=1
 AND EXISTS(SELECT 1 FROM scoped_units WHERE unit_id=g.unit_id)
 `+(unitId?'AND g.unit_id=?':'')+' LIMIT 1').bind(TENANT,a.email,TENANT,TENANT,a.email,capability,...(unitId?[unitId]:[])).first();
 if(!q)throw new ERPError('Akses ERP memerlukan penempatan staff dan grant legal-unit yang disetujui secara independen',403);
}
export async function erpProjectUnit(db:D1DB,id:string){
 const row=await db.prepare("SELECT s.legal_entity_id FROM rticore_erp_project_scopes s JOIN rticore_delivery_projects p ON p.id=s.project_id AND p.tenant_id=s.tenant_id JOIN rticore_erp_org_units u ON u.tenant_id=s.tenant_id AND u.id=s.legal_entity_id AND u.kind='legal_entity' AND u.active=1 WHERE s.tenant_id=? AND s.project_id=? AND s.status='approved'").bind(TENANT,id).first<{legal_entity_id:string}>();
 if(!row)throw new ERPError('Legal entity proyek belum disetujui',409);
 return row.legal_entity_id;
}
export async function erpOpportunityUnit(db:D1DB,id:string){
 const row=await db.prepare("SELECT s.legal_entity_id FROM rticore_erp_opportunity_scopes s JOIN rticore_erp_org_units u ON u.tenant_id=s.tenant_id AND u.id=s.legal_entity_id AND u.kind='legal_entity' AND u.active=1 WHERE s.tenant_id=? AND s.opportunity_id=? AND s.status='approved'").bind(TENANT,id).first<{legal_entity_id:string}>();
 if(!row)throw new ERPError('Legal entity Opportunity belum disetujui',409);
 return row.legal_entity_id;
}
export async function erpAtom(a:BoQIdentity,guard:string,args:(string|number|null)[],writes:ReturnType<D1DB['prepare']>[],area:string,id:string,action:string,data:unknown){
 erpAssert(!a.rolePreview,'Role preview tidak diizinkan mengubah transaksi ERP',403);
 await atomicSales(a.db,guard,args,[...writes,operationEvent(a.db,area,id,action,a.email,data)]);
}
