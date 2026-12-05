import type {EntityScope} from './postgres-entity-scope';

type Statement={sql:string;args:unknown[]};
type Result={rows:(Record<string,unknown>|null)[];rowCount:number};
type Execute=(scope:EntityScope,statements:Statement[])=>Promise<Result[]>;

// Fixed read-only SQL. All three identifiers are bound, never interpolated.
// Both checks and row selection run in the authorized serializable transaction.
export const scopedResourceRLSCheckSQL="SELECT row_security_active('public.rticore_resource_allocations'::regclass) AND row_security_active('public.rticore_erp_opportunity_scopes'::regclass) AS enforced";
export const scopedResourceReadSQL=`SELECT a.id,a.opportunity_id,a.allocation_month,a.person_days,a.status
 FROM public.rticore_resource_allocations a
 JOIN public.rticore_erp_opportunity_scopes s ON s.tenant_id=a.tenant_id AND s.opportunity_id=a.opportunity_id
 WHERE a.tenant_id=$1 AND s.legal_entity_id=$2 AND a.opportunity_id=$3 AND s.status='approved'
 AND row_security_active('public.rticore_resource_allocations'::regclass)
 AND row_security_active('public.rticore_erp_opportunity_scopes'::regclass)
 ORDER BY a.allocation_month,a.id LIMIT 100`;

export async function readScopedResourceAllocations(execute:Execute,input:{sessionToken:string;tenant:string;entity:string;opportunity:string;email:string}){
 const {sessionToken,tenant,entity,opportunity,email}=input;
 if(![tenant,entity,opportunity].every(v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v)))throw Error('ENTITY_SCOPE_INVALID');
 const result=await execute({sessionToken,tenant,entity,capability:'resource',expectedActor:{email,role:'admin'}},[
  {sql:scopedResourceRLSCheckSQL,args:[]},
  {sql:scopedResourceReadSQL,args:[tenant,entity,opportunity]}
 ]);
 if(result.length!==2||result[0].rows.length!==1||result[0].rowCount!==1||result[0].rows[0]?.enforced!==true)throw Error('SCOPED_RESOURCE_RLS_REQUIRED');
 // Strict output allowlist, independent of query shape.
 if(result[1].rows.length>100||result[1].rowCount!==result[1].rows.length)throw Error('SCOPED_RESOURCE_INVALID_RESULT');
 return result[1].rows.map(row=>{
  if(!row||typeof row.id!=='string'||row.opportunity_id!==opportunity||typeof row.allocation_month!=='string'||typeof row.person_days!=='number'||!Number.isFinite(row.person_days)||typeof row.status!=='string'||!['active','cancelled'].includes(row.status))throw Error('SCOPED_RESOURCE_INVALID_RESULT');
  return {id:row.id,opportunity_id:row.opportunity_id,allocation_month:row.allocation_month,person_days:row.person_days,status:row.status};
 });
}
