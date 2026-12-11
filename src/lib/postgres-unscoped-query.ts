import type {BatchClient,BatchResult} from './postgres-atomic-batch';
export type SingleQueryConfig={text:string;values:unknown[];queryMode:'extended'};
type SingleQueryClient=BatchClient & {query(config:SingleQueryConfig):Promise<BatchResult>};

// Generic server-owned statements must never inherit a previous scoped request.
// Do not widen RLS policies or silently clear a contaminated physical connection.
const scopeSQL="SELECT nullif(current_setting('rticore.tenant_id',true),'') AS tenant, nullif(current_setting('rticore.legal_entity_id',true),'') AS entity, nullif(current_setting('rticore.report_owner_email',true),'') AS owner, nullif(current_setting('rticore.cams_source_tenant_id',true),'') AS source";
const clean=(r:BatchResult)=>r.rows.length===1&&['tenant','entity','owner','source'].every(k=>r.rows[0][k]===null);
export async function executeUnscopedQuery(pool:{connect():Promise<SingleQueryClient>},sql:string,args?:unknown[]):Promise<BatchResult>{
 // Server-owned DML/queries only. No raw transaction control or maintenance DDL.
 // Force PostgreSQL extended protocol even with zero parameters. The server rejects
 // multiple statements at parse time. Only reviewed server-owned SQL is permitted.
 if(!/^\s*(SELECT|WITH|INSERT|UPDATE|DELETE)\b/i.test(sql))throw Error('UNSCOPED_QUERY_KIND_DENIED');
 const client=await pool.connect();
 let discard:Error|undefined;
 let phase:'begin'|'work'|'commit'='begin';
 try{
  await client.query('BEGIN');
  phase='work';
  if(!clean(await client.query(scopeSQL))){discard=Error('Unexpected pooled unscoped state');throw Error('UNSCOPED_POOL_CONTAMINATED');}
  const result=await client.query({text:sql,values:args??[],queryMode:'extended'});
  // Scope may only be established by the explicit authorized transaction adapters.
  // This also rolls back a generic statement attempting to establish a session scope.
  if(!clean(await client.query(scopeSQL))){discard=Error('Unexpected unscoped state after query');throw Error('UNSCOPED_QUERY_SCOPE_CHANGED');}
  phase='commit';
  await client.query('COMMIT');
  return result;
 }catch(e){
  if(phase!=='work')discard=Error('Unscoped transaction boundary uncertain');
  try{await client.query('ROLLBACK');}catch{discard=Error('Unscoped rollback failed');}
  throw e;
 }finally{client.release(discard);}
}
