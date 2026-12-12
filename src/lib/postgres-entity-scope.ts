import {createHash} from 'node:crypto';
import type {BatchClient,BatchResult} from './postgres-atomic-batch';

export type EntityScope={sessionToken:string;tenant:string;entity:string;capability:string;expectedActor?:{email:string;role:string}};
type Statement={sql:string;args:unknown[]};

// Server-owned queries only. Never pass arbitrary request SQL, role or actor.
// Legal entity and capability are independently validated against the live IAM
// session, role matrix, grant and approved affiliation on the same connection.
export const entityScopeAuthorizationSQL=`WITH RECURSIVE scoped(unit_id) AS (
 SELECT s.unit_id FROM rticore_erp_staff_org s
 JOIN rticore_erp_org_units u ON u.tenant_id=s.tenant_id AND u.id=s.unit_id AND u.active=1
 JOIN rticore_iam_sessions sess ON lower(sess.email)=lower(s.email) AND sess.token_hash=$1
 WHERE s.tenant_id=$2 AND s.status='approved'
 UNION
 SELECT u.parent_id FROM rticore_erp_org_units u JOIN scoped x ON x.unit_id=u.id
 JOIN rticore_erp_org_units p ON p.tenant_id=u.tenant_id AND p.id=u.parent_id AND p.active=1
 WHERE u.tenant_id=$2 AND u.active=1 AND u.parent_id IS NOT NULL
)
SELECT m.email,m.role FROM rticore_iam_sessions sess
 JOIN rticore_members m ON m.email=sess.email AND m.active=1
 JOIN rticore_iam_credentials c ON c.email=m.email AND c.enrolled_at IS NOT NULL
 AND c.password_hash IS NOT NULL AND length(c.password_hash)>0
 AND c.totp_cipher IS NOT NULL AND length(c.totp_cipher)>0
 AND c.invite_hash IS NULL AND c.invite_expires IS NULL
 JOIN rticore_erp_role_capability_matrix pol ON pol.role=m.role AND pol.capability=$4 AND pol.allowed=1
 JOIN rticore_erp_capability_grants g ON lower(g.email)=lower(m.email) AND g.tenant_id=$2 AND g.unit_id=$3 AND g.capability=$4 AND g.status='approved'
 JOIN rticore_erp_org_units u ON u.tenant_id=$2 AND u.id=$3 AND u.kind='legal_entity' AND u.active=1
 WHERE sess.token_hash=$1 AND sess.expires_at>now() AND sess.last_seen>now()-interval '30 minutes'
 AND EXISTS(SELECT 1 FROM scoped WHERE unit_id=$3)
 LIMIT 1`;

export async function executeAuthorizedEntityBatch(pool:{connect():Promise<BatchClient>},scope:EntityScope,statements:Statement[]):Promise<BatchResult[]>{
 if(!/^[A-Za-z0-9_-]{43}$/.test(scope.sessionToken)||![scope.tenant,scope.entity,scope.capability].every(v=>typeof v==='string'&&v.length>0&&v.length<=128&&v.trim()===v))throw Error('ENTITY_SCOPE_INVALID');
 const client=await pool.connect();
 let discard:Error|undefined;
 let phase:'begin'|'work'|'commit'='begin';
 try{
  const begin=await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  if(begin.command!=='BEGIN')throw Error('ENTITY_SCOPE_BEGIN_UNCONFIRMED');
  phase='work';
  const prior=await client.query("SELECT nullif(current_setting('rticore.tenant_id',true),'') AS tenant, nullif(current_setting('rticore.legal_entity_id',true),'') AS entity, nullif(current_setting('rticore.report_owner_email',true),'') AS owner, nullif(current_setting('rticore.cams_source_tenant_id',true),'') AS source");
  if(prior.rows.length!==1||prior.rows[0].tenant!==null||prior.rows[0].entity!==null||prior.rows[0].owner!==null||prior.rows[0].source!==null){discard=Error('Unexpected pooled scope');throw Error('ENTITY_SCOPE_POOL_CONTAMINATED');}
  const tokenHash=createHash('sha256').update(scope.sessionToken).digest('hex');
  const auth=await client.query(entityScopeAuthorizationSQL,[tokenHash,scope.tenant,scope.entity,scope.capability]);
  if(auth.rows.length!==1||typeof auth.rows[0].email!=='string'||(scope.expectedActor&&(auth.rows[0].email!==scope.expectedActor.email||auth.rows[0].role!==scope.expectedActor.role)))throw Error('ENTITY_SCOPE_DENIED');
  await client.query("SELECT set_config('rticore.tenant_id',$1,true),set_config('rticore.legal_entity_id',$2,true)",[scope.tenant,scope.entity]);
  const results:BatchResult[]=[];
  let changes=0;
  for(const statement of statements){
   const result=await client.query(statement.sql.replace(/\bchanges\s*\(\s*\)/gi,String(changes)),statement.args);
   changes=result.rowCount??0;results.push(result);
  }
  phase='commit';
  const commit=await client.query('COMMIT');
  if(commit.command!=='COMMIT')throw Error('ENTITY_SCOPE_COMMIT_UNCONFIRMED');
  return results;
 }catch(e){
  // A lost BEGIN/COMMIT response leaves connection or transaction state uncertain.
  // A later successful ROLLBACK cannot establish whether COMMIT took effect.
  if(phase!=='work')discard=Error('Scoped transaction boundary uncertain');
  try{const rollback=await client.query('ROLLBACK');if(rollback.command!=='ROLLBACK')throw Error('Rollback not confirmed');}catch{discard=Error('Scoped rollback failed');}
  throw e;
 }
 finally{client.release(discard);}
}
