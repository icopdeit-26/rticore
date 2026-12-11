import type {BatchClient,BatchResult} from './postgres-atomic-batch';

type Query=(sql:string,args?:unknown[])=>Promise<BatchResult>;
export type CamsTransactionScope={tenant:string;source:string;entity:string};
const cleanScopeSQL="SELECT nullif(current_setting('rticore.tenant_id',true),'') AS tenant, nullif(current_setting('rticore.legal_entity_id',true),'') AS entity, nullif(current_setting('rticore.report_owner_email',true),'') AS owner, nullif(current_setting('rticore.cams_source_tenant_id',true),'') AS source";
const valid=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.length<=128&&s.trim()===s&&!/[\u0000-\u001f\u007f]/.test(s);

// Server-owned callbacks only. The caller must authenticate the service/session,
// derive expected mapping from trusted configuration, and recheck authorization
// in the same transaction. GUC values alone are not authenticated identities.
// Not connected to a production route until authenticated E2E acceptance.
export async function executeCamsScopedTransaction<T>(
 pool:{connect():Promise<BatchClient>},
 scope:CamsTransactionScope,
 expected:CamsTransactionScope,
 authorize:(query:Query)=>Promise<boolean>,
 work:(query:Query)=>Promise<T>
):Promise<T>{
 if(scope.tenant!=='defendit360'||scope.tenant!==expected.tenant||scope.source!==expected.source||scope.entity!==expected.entity||!valid(scope.source)||!valid(scope.entity))throw Error('CAMS_SCOPE_DENIED');
 const client=await pool.connect();
 let phase:'begin'|'work'|'commit'='begin',discard:Error|undefined,active=false;
 const query:Query=(sql,args)=>{if(!active)throw Error('CAMS_SCOPE_TRANSACTION_CLOSED');return client.query(sql,args);};
 try{
  await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  phase='work';
  const prior=await client.query(cleanScopeSQL);
  if(prior.rows.length!==1||!['tenant','entity','owner','source'].every(k=>prior.rows[0][k]===null)){
   discard=Error('Unexpected pooled CAMS scope');throw Error('CAMS_SCOPE_POOL_CONTAMINATED');
  }
  await client.query("SELECT set_config('rticore.tenant_id',$1,true),set_config('rticore.legal_entity_id',$2,true),set_config('rticore.cams_source_tenant_id',$3,true)",[scope.tenant,scope.entity,scope.source]);
  const assertBoundScope=async()=>{
   const current=await client.query(cleanScopeSQL);
   const row=current.rows[0];
   if(current.rows.length!==1||row.tenant!==scope.tenant||row.entity!==scope.entity||row.source!==scope.source||row.owner!==null){
    discard=Error('Unexpected CAMS transaction scope change');
    throw Error('CAMS_SCOPE_CHANGED');
   }
  };
  await assertBoundScope();
  active=true;
  if(await authorize(query)!==true)throw Error('CAMS_SCOPE_DENIED');
  await assertBoundScope();
  const result=await work(query);
  active=false;
  await assertBoundScope();
  phase='commit';
  await client.query('COMMIT');
  return result;
 }catch(error){
  active=false;
  if(phase!=='work')discard=Error('CAMS transaction boundary uncertain');
  try{await client.query('ROLLBACK');}catch{discard=Error('CAMS scope rollback failed');}
  throw error;
 }finally{active=false;client.release(discard);}
}
