import {createHash,randomUUID} from 'node:crypto';
import type {BatchClient,BatchResult} from './postgres-atomic-batch';

// Single-tenant compatibility surface: this must not be used for arbitrary
// tenant selection or legal-entity authorization. No request-provided SQL.
export type ReportScope={sessionToken:string;tenant:string;email:string;assignedRole:string};
export type ReportCommand={kind:'list'}|{kind:'save';id:string;title:string;definition:string;version:number;auditSnapshot:string};
export async function executePersonalReport(pool:{connect():Promise<BatchClient>},scope:ReportScope,command:ReportCommand):Promise<BatchResult>{
 if(!/^[A-Za-z0-9_-]{43}$/.test(scope.sessionToken)||scope.tenant!=='defendit360'||!scope.email||scope.email.length>254||!['admin','sales','marketing','finance','approver'].includes(scope.assignedRole))throw Error('REPORT_SCOPE_DENIED');
 const client=await pool.connect();let discard:Error|undefined;
 let phase:'begin'|'work'|'commit'='begin';
 try{
  await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  phase='work';
  const prior=await client.query("SELECT nullif(current_setting('rticore.tenant_id',true),'') AS tenant, nullif(current_setting('rticore.legal_entity_id',true),'') AS entity, nullif(current_setting('rticore.report_owner_email',true),'') AS owner, nullif(current_setting('rticore.cams_source_tenant_id',true),'') AS source");
  if(prior.rows.length!==1||prior.rows[0].tenant!==null||prior.rows[0].entity!==null||prior.rows[0].owner!==null||prior.rows[0].source!==null){discard=Error('Unexpected pooled report scope');throw Error('REPORT_SCOPE_POOL_CONTAMINATED');}
  const auth=await client.query("SELECT m.email,m.role FROM rticore_iam_sessions s JOIN rticore_members m ON m.email=s.email AND m.active=1 JOIN rticore_iam_credentials c ON c.email=m.email AND c.enrolled_at IS NOT NULL AND c.password_hash IS NOT NULL AND length(c.password_hash)>0 AND length(c.totp_cipher)>0 AND c.invite_hash IS NULL AND c.invite_expires IS NULL WHERE s.token_hash=$1 AND s.expires_at>now() AND s.last_seen>now()-interval '30 minutes'",[createHash('sha256').update(scope.sessionToken).digest('hex')]);
  if(auth.rows.length!==1||auth.rows[0].email!==scope.email||auth.rows[0].role!==scope.assignedRole)throw Error('REPORT_SCOPE_DENIED');
  await client.query("SELECT set_config('rticore.tenant_id',$1,true),set_config('rticore.report_owner_email',$2,true)",[scope.tenant,auth.rows[0].email]);
  let result:BatchResult;
  if(command.kind==='list'){
   result=await client.query('SELECT * FROM rticore_report_definitions WHERE tenant_id=$1 AND owner_email=$2 ORDER BY updated_at DESC LIMIT 100',[scope.tenant,scope.email]);
  }else{
   result=command.version===0
    ?await client.query('INSERT INTO rticore_report_definitions(id,tenant_id,title,owner_email,definition_json,version) VALUES($1,$2,$3,$4,$5,1)',[command.id,scope.tenant,command.title,scope.email,command.definition])
    :await client.query('UPDATE rticore_report_definitions SET title=$1,definition_json=$2,version=$3,updated_at=CURRENT_TIMESTAMP WHERE id=$4 AND tenant_id=$5 AND owner_email=$6 AND version=$7',[command.title,command.definition,command.version+1,command.id,scope.tenant,scope.email,command.version]);
   if(result.rowCount!==1)throw Error('REPORT_WRITE_CONFLICT');
   const audit=await client.query('INSERT INTO rticore_operations_events(id,tenant_id,area,entity_id,action,actor_email,snapshot_json) VALUES($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),scope.tenant,'report',command.id,'SAVE',scope.email,command.auditSnapshot]);
   if(audit.rowCount!==1)throw Error('REPORT_AUDIT_CONFLICT');
  }
  phase='commit';
  await client.query('COMMIT');return result;
 }catch(e){if(phase!=='work')discard=Error('Report transaction boundary uncertain');try{await client.query('ROLLBACK');}catch{discard=Error('Report scope rollback failed');}throw e;}
 finally{client.release(discard);}
}
