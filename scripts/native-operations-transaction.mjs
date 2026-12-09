// Dedicated connection only. Never acknowledge a job after an ambiguous transaction.
export class MaintenanceTransactionUncertain extends Error {
 constructor(){super('Maintenance transaction unavailable or uncertain; stop worker');this.name='MaintenanceTransactionUncertain';}
}

export function createMaintenanceScope(db,args){
 let unusable=false;
 const stop=()=>{unusable=true;return new MaintenanceTransactionUncertain();};
 return async work=>{
  if(unusable)throw stop();
  try{const begin=await db.query('BEGIN');if(begin.command!=='BEGIN')throw Error('Maintenance begin not confirmed');}catch{throw stop();}
  let phase='setup';
  try{
   const prior=(await db.query("SELECT nullif(current_setting('rticore.tenant_id',true),'') AS tenant,nullif(current_setting('rticore.legal_entity_id',true),'') AS entity,nullif(current_setting('rticore.report_owner_email',true),'') AS owner,nullif(current_setting('rticore.cams_source_tenant_id',true),'') AS source")).rows;
   if(prior.length!==1||prior[0].tenant!==null||prior[0].entity!==null||prior[0].owner!==null||prior[0].source!==null)throw Error('Maintenance scope contaminated');
   await db.query("SELECT set_config('rticore.tenant_id',$1,true),set_config('rticore.legal_entity_id',$2,true)",args.slice(0,2));
   const auth=(await db.query('SELECT rticore_fg_maintenance_actor($1,$2,$3) AS allowed',args)).rows;
   if(auth.length!==1||auth[0].allowed!==true)throw Error('Maintenance authorization denied');
   phase='work';
   const value=await work();
   phase='commit';
   const result=await db.query('COMMIT');
   if(result.command!=='COMMIT')throw Error('Maintenance commit not confirmed');
   return value;
  }catch(e){
   // A failed COMMIT response cannot distinguish committed from rolled back.
   // Even a successful subsequent ROLLBACK does not resolve that ambiguity.
   try{const rollback=await db.query('ROLLBACK');if(rollback.command!=='ROLLBACK')throw Error('Maintenance rollback not confirmed');}catch{throw stop();}
   if(phase!=='work')throw stop();
   throw e;
  }
 };
}

export async function runMaintenanceJob(scoped,work,acknowledgeFailure){
 try{await scoped(work);return 'succeeded';}
 catch(e){
  if(e instanceof MaintenanceTransactionUncertain)throw e;
  const failed=await scoped(acknowledgeFailure);
  return failed?.ok===true?'retry_or_dead_letter':'lease_lost';
 }
}
