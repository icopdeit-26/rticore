// Read-only regional target acceptance. The importer retains its atomic locks and checks.
import {Client} from 'pg';
import {resolveImportTarget,verifiedSourceSHA256} from './import-postal-native.mjs';
const scope=process.env.RTICORE_POSTAL_IMPORT_SCOPE;
try{
 if(scope==='production'&&process.env.RTICORE_POSTAL_PRODUCTION_APPROVED_COVERAGE!=='regional32')throw Error('coverage');
 const target=resolveImportTarget(scope,verifiedSourceSHA256);
 const db=new Client({connectionString:target.connectionString,ssl:{rejectUnauthorized:true},connectionTimeoutMillis:15000});
 await db.connect();
 try{
  await db.query('BEGIN READ ONLY');
  await db.query("SET LOCAL statement_timeout='30s'");
  const identity=(await db.query("SELECT current_database() AS db,(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls,current_schema() AS schema,has_schema_privilege(current_user,'public','CREATE') AS can_create")).rows[0];
  if(identity.db!==target.expectedDb||identity.tls!==true||identity.schema!=='public'||!identity.can_create)throw Error('target identity');
  const tables=['rticore_postal_areas','rticore_postal_lookup','rticore_postal_import_state'];
  const counts={};
  for(const table of tables){
   const qualified='public.'+table;
   const rights=(await db.query("SELECT to_regclass($1) IS NOT NULL AS present,has_table_privilege(current_user,$1,'SELECT') AS can_read,has_table_privilege(current_user,$1,'INSERT') AS can_insert",[qualified])).rows[0];
   if(!rights.present||!rights.can_read||!rights.can_insert)throw Error('table access');
   counts[table]=Number((await db.query('SELECT count(*) AS n FROM '+qualified)).rows[0].n);
  }
  if(Object.values(counts).some(n=>n!==0))throw Error('nonempty');
  const marker=(await db.query("SELECT to_regclass('public.rticore_postal_regional_state') IS NOT NULL AS present")).rows[0];
  // Initial release must not reuse a marker of unknown provenance.
  if(marker.present)throw Error('existing regional marker');
  if(scope==='production'){
   const role=(await db.query("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rticore_app') AS present")).rows[0];
   if(!role.present)throw Error('runtime role');
   for(const table of tables){
    const p=(await db.query("SELECT has_table_privilege('rticore_app',$1,'SELECT') AS can_read",['public.'+table])).rows[0];
    if(!p.can_read)throw Error('runtime access');
   }
  }
  await db.query('COMMIT');
  console.log(JSON.stringify({result:'regional32-target-preflight-pass',scope,tls:true,emptyMaster:true,regionalMarkerAbsent:true,readOnly:true}));
 }catch(e){await db.query('ROLLBACK');throw e;}finally{await db.end();}
}catch{console.error('Regional32 target preflight HOLD: verify target identity, TLS, empty master, marker and privileges privately. No database changes.');process.exitCode=1;}
