// Read-only offline reconciliation of exported ledger metadata. Never applies SQL or writes receipts.
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {nativeMigrationManifest} from './native-migration-manifest.mjs';
import {compareLedger} from './native-migration-ledger.mjs';

export function auditExport(manifest, snapshot, verifySource) {
 if(!snapshot || !/^br-[a-z0-9-]+$/.test(snapshot.observed_branch_id||'') ||
    !Array.isArray(snapshot.rows) || typeof verifySource!=='function') throw Error('INVALID_LEDGER_EXPORT');
 const markerMatches=snapshot.marker?.branch_id===snapshot.observed_branch_id && snapshot.marker?.scope==='isolated_staging';
 const result=compareLedger(manifest,snapshot.rows,verifySource);
 const observedPaths=new Set(snapshot.rows.map(r=>r.path));
 // Separate receipt content integrity from ordering: a valid historical receipt
 // after a missing predecessor is not eligible for replay or ledger backfill.
 const counts=new Map();
 for(const row of snapshot.rows)counts.set(row.path,(counts.get(row.path)||0)+1);
 const entries=new Map(manifest.map(m=>[m.path,m]));
 const contentInvalid=new Set();
 for(const row of snapshot.rows){
  const expected=entries.get(row.path);
  if(!expected||counts.get(row.path)!==1||!compareLedger([expected],[row],verifySource).complete)contentInvalid.add(row.path);
 }
 const orderInvalid=result.invalid.filter(path=>!contentInvalid.has(path));
 const replayAllowed=markerMatches&&result.invalid.length===0&&!result.complete;
 const blockers=[
  ...(!markerMatches?['TARGET_MARKER_MISMATCH']:[]),
  ...(contentInvalid.size?['RECEIPT_CONTENT_OR_PROVENANCE_INVALID']:[]),
  ...(orderInvalid.length?['RECEIPT_ORDER_INVALID']:[])
 ];
 let prefix=0;
 while(prefix<manifest.length && observedPaths.has(manifest[prefix].path) && !result.invalid.includes(manifest[prefix].path))prefix++;
 return {scope:'offline_ledger_metadata_only',branch:snapshot.observed_branch_id,marker_matches:markerMatches,
   expected_count:manifest.length,recorded_count:snapshot.rows.length,valid_ordered_prefix:prefix,
   invalid:result.invalid,missing:result.missing,next:result.next,
   content_invalid:[...contentInvalid],order_invalid:orderInvalid,
   replay_eligible:replayAllowed,next_replay_path:replayAllowed?result.next:null,blockers,
   ledger_complete:markerMatches&&result.complete,production_certified:false,
   action:markerMatches&&result.complete?'review_schema_and_runtime_acceptance':replayAllowed?'review_next_ordered_migration':'reconcile_in_fresh_isolated_rehearsal'};
}
function git(args){return execFileSync('git',args,{maxBuffer:16*1024*1024,stdio:['ignore','pipe','ignore']});}
function main(){
 const file=process.argv[2];
 if(!file||process.argv.length!==3)throw Error('USE_OFFLINE_EXPORT_JSON');
 const snapshot=JSON.parse(readFileSync(file,'utf8'));
 const head=git(['rev-parse','HEAD']).toString().trim();
 const manifest=nativeMigrationManifest();
 const hash=b=>createHash('sha256').update(b).digest('hex');
 if(!manifest.every(m=>hash(git(['show',head+':'+m.path]))===m.sha256))throw Error('DIRTY_MIGRATION_SOURCE');
 const ancestor=new Map();
 const verifySource=row=>{
  try{
   if(!/^[a-f0-9]{40}$/.test(row.source_sha||''))return false;
   if(!ancestor.has(row.source_sha)){git(['merge-base','--is-ancestor',row.source_sha,head]);ancestor.set(row.source_sha,true);}
   return hash(git(['show',row.source_sha+':'+row.path]))===row.sha256;
  }catch{return false;}
 };
 const report=auditExport(manifest,snapshot,verifySource);
 console.log(JSON.stringify(report,null,2));
 if(!report.ledger_complete)process.exitCode=2;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main();
