import test from 'node:test';
import assert from 'node:assert/strict';
import {auditExport} from '../scripts/native-ledger-offline-audit.mjs';
const stream='deployment/hostinger/migrations';
const paths=['0053_first.sql','0054_second.sql','0057_third.sql'].map(f=>stream+'/'+f);
const manifest=paths.map((path,i)=>({path,sha256:String(i+1).repeat(64)}));
const branch='br-isolated-fixture';
const marker={branch_id:branch,scope:'isolated_staging'};
const rows=manifest.map((m,i)=>({...m,stream,version:Number(m.path.split('/').at(-1).slice(0,4)),source_sha:'a'.repeat(40),applied_at:new Date(1700000000000+i).toISOString()}));
const verify=()=>true;
const snap=(records,mark=marker)=>({observed_branch_id:branch,marker:mark,rows:records});
test('offline audit accepts complete ordered receipts only with matching marker',()=>{
 const r=auditExport(manifest,snap(rows),verify);
 assert.equal(r.ledger_complete,true);assert.equal(r.valid_ordered_prefix,3);assert.equal(r.production_certified,false);
});
test('missing leading receipt invalidates later receipts even when hashes match',()=>{
 const r=auditExport(manifest,snap(rows.slice(1)),verify);
 assert.equal(r.recorded_count,2);assert.equal(r.valid_ordered_prefix,0);
 assert.deepEqual(r.missing,[paths[0]]);assert.deepEqual(r.invalid,paths.slice(1));assert.equal(r.ledger_complete,false);
});
test('inherited marker, mismatched checksum, provenance and chronology fail closed',()=>{
 assert.equal(auditExport(manifest,snap(rows,{...marker,branch_id:'br-parent'}),verify).ledger_complete,false);
 assert.equal(auditExport(manifest,snap([{...rows[0],sha256:'f'.repeat(64)},...rows.slice(1)]),verify).valid_ordered_prefix,0);
 assert.equal(auditExport(manifest,snap(rows),()=>false).ledger_complete,false);
 assert.equal(auditExport(manifest,snap([rows[0],{...rows[1],applied_at:'2000-01-01T00:00:00Z'},rows[2]]),verify).ledger_complete,false);
});
test('missing provenance verifier and malformed exports are rejected',()=>{
 assert.throws(()=>auditExport(manifest,snap(rows)),/INVALID_LEDGER_EXPORT/);
 assert.throws(()=>auditExport(manifest,{...snap(rows),observed_branch_id:'production'},verify),/INVALID_LEDGER_EXPORT/);
});

test('valid suffix is order-invalid but never eligible for backfill or replay',()=>{
 const result=auditExport(manifest,snap(rows.slice(1)),verify);
 assert.deepEqual(result.content_invalid,[]);
 assert.deepEqual(result.order_invalid,paths.slice(1));
 assert.equal(result.next,paths[0]);assert.equal(result.next_replay_path,null);
 assert.equal(result.replay_eligible,false);
 assert.deepEqual(result.blockers,['RECEIPT_ORDER_INVALID']);
});
test('only a clean ordered prefix on a matching isolated marker is eligible for next migration review',()=>{
 const r=auditExport(manifest,snap(rows.slice(0,1)),verify);
 assert.equal(r.replay_eligible,true);assert.equal(r.next_replay_path,paths[1]);
 assert.equal(r.production_certified,false);assert.deepEqual(r.blockers,[]);
 assert.equal(auditExport(manifest,snap(rows),verify).replay_eligible,false);
 const wrong=auditExport(manifest,snap([],{...marker,branch_id:'br-other'}),verify);
 assert.equal(wrong.replay_eligible,false);assert.deepEqual(wrong.blockers,['TARGET_MARKER_MISMATCH']);
});
test('bad checksums, duplicate rows and source provenance are content blockers',()=>{
 for(const invalid of [[{...rows[0],sha256:'f'.repeat(64)}],[rows[0],rows[0]]]){
  const r=auditExport(manifest,snap(invalid),verify);
  assert.deepEqual(r.content_invalid,[paths[0]]);
  assert.equal(r.next_replay_path,null);
  assert.ok(r.blockers.includes('RECEIPT_CONTENT_OR_PROVENANCE_INVALID'));
 }
 assert.equal(auditExport(manifest,snap(rows.slice(0,1)),()=>false).replay_eligible,false);
});
