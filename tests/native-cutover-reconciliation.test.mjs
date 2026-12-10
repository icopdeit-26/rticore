import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {compareCatalog,endpointConfig,collectCatalog} from '../scripts/native-cutover-reconciliation.mjs';
import {nativeMigrationManifest} from '../scripts/native-migration-manifest.mjs';
const kinds=['columns','constraint','index','trigger','routine'];
const row=(kind,id=1,fp=2)=>({kind,identity_hash:String(id).repeat(64),fingerprint:String(fp).repeat(64)});
const snap=rows=>({major:18,search_path:'public',rows,totalRowCount:rows.length,truncated:false});
test('catalog identifies missing, extra and changed separately without conflating identity',()=>{
 const a=kinds.map(k=>row(k)),b=kinds.map(k=>row(k));
 a.push(row('columns',3));b.push(row('columns',4));b[1]=row('constraint',1,5);
 const out=compareCatalog(snap(a),snap(b));
 assert.deepEqual(out[0].missing,['4'.repeat(64)]);assert.deepEqual(out[0].extra,['3'.repeat(64)]);
 assert.deepEqual(out[1].changed,['1'.repeat(64)]);
 assert.throws(()=>compareCatalog({...snap(a),major:16},snap(b)),/CONTEXT/);
 assert.throws(()=>compareCatalog({...snap(a),truncated:true},snap(b)),/INCOMPLETE/);
 assert.throws(()=>compareCatalog(snap([...a,a[0]]),snap(b)),/DUPLICATE/);
});
test('historical observed receipt hashes match current source bytes; no claim of live production application',()=>{
 const e=JSON.parse(readFileSync('docs/evidence/v304-synthetic-ledger-observation-20261210.json','utf8'));
 assert.equal(e.production_certified,false);assert.equal(e.rows.length,43);
 assert.equal(new Set(e.rows.map(r=>r.path)).size,43);
 const manifest=nativeMigrationManifest();
 const present=manifest.filter(m=>e.rows.some(r=>r.path===m.path));
 assert.deepEqual(present.map(m=>m.path),e.rows.map(r=>r.path));
 for(const r of e.rows){assert.match(r.source_sha,/^[0-9a-f]{40}$/);assert.equal(createHash('sha256').update(readFileSync(r.path)).digest('hex'),r.sha256);}
});
test('target configuration rejects missing TLS, wrong host and extra options',()=>{
 const env={X_URL:'postgresql://audit:fake@stage.example.invalid/db?sslmode=verify-full',X_EXPECTED_HOST:'stage.example.invalid',X_EXPECTED_DATABASE:'db',X_EXPECTED_ROLE:'audit'};
 assert.equal(endpointConfig(env,'X').host,'stage.example.invalid');
 for(const url of [env.X_URL.replace('verify-full','require'),env.X_URL.replace('stage.','other.'),env.X_URL+'&options=x'])assert.throws(()=>endpointConfig({...env,X_URL:url},'X'));
});
test('catalog collection fails closed on wrong runtime identity without running inventory',async()=>{
 const calls=[];const client={async query(sql){calls.push(sql);return {rows:[{db:'wrong',role:'audit',login:'audit',ro:'on'}]};}};
 await assert.rejects(collectCatalog(client,{database:'expected',role:'audit'}),/LIVE_TARGET_MISMATCH/);
 assert.equal(calls.length,3);assert.equal(calls.at(-1),'ROLLBACK');
});
