import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyRecovery,recoveryDigestSQL,recoveryCatalogSQL} from '../scripts/native-recovery-data-parity.mjs';
const row={name:'example',columns:[['id','text']]};
const digest='a'.repeat(64);
function mock(rows=[row],d=digest,n='2'){
 const commands=[];
 return {commands,async query(q){commands.push(q);
 if(q.includes('jsonb_agg'))return {rows};
 if(q.includes('string_agg'))return {rows:[{n,digest:d}]};
 return {rows:[]};}};
}
test('identical data and columns, read-only snapshots and no digest output',async()=>{
 const a=mock(),b=mock();const r=await verifyRecovery(a,b);
 assert.equal(r.complete,true);assert.equal(r.matched,1);assert.equal(r.sourceRecords,'2');
 assert.ok(!JSON.stringify(r).includes(digest));
 assert.ok(a.commands[0].includes('READ ONLY'));assert.ok(b.commands.includes('SET LOCAL row_security=off'));
 assert.equal(a.commands.at(-1),'COMMIT');
});
test('mismatch and additive schema handling',async()=>{
 assert.equal((await verifyRecovery(mock(),mock([row],'b'.repeat(64)))).complete,false);
 const other={name:'extra',columns:[['id','text']]};
 assert.equal((await verifyRecovery(mock(),mock([row,other]))).complete,false);
 assert.equal((await verifyRecovery(mock(),mock([row,other]),{allowAdditionalTables:true})).complete,true);
 assert.equal((await verifyRecovery(mock(),mock([{...row,columns:[['id','int']]}]))).complete,false);
});
test('invalid or empty inventory fails closed and rolls back',async()=>{
 const a=mock([]),b=mock();await assert.rejects(verifyRecovery(a,b),/EMPTY_PUBLIC_INVENTORY/);
 assert.equal(a.commands.at(-1),'ROLLBACK');assert.equal(b.commands.at(-1),'ROLLBACK');
});
test('quoted identifiers cannot become SQL syntax',()=>{
 assert.ok(recoveryDigestSQL('x"; DROP TABLE y;--').includes('public."x""; DROP TABLE y;--"'));
});

test('both endpoints use canonical session settings before reading inventory',async()=>{
 const a=mock(),b=mock(); await verifyRecovery(a,b);
 const required=["SET LOCAL search_path = pg_catalog","SET LOCAL TimeZone = 'UTC'","SET LOCAL DateStyle = 'ISO, YMD'","SET LOCAL IntervalStyle = 'iso_8601'","SET LOCAL extra_float_digits = 3","SET LOCAL bytea_output = 'hex'","SET LOCAL lc_monetary = 'C'"];
 for(const c of [a,b]){const i=c.commands.findIndex(q=>q.includes('jsonb_agg'));for(const setting of required){assert.ok(c.commands.indexOf(setting)>0&&c.commands.indexOf(setting)<i,setting);}}
 assert.ok(recoveryDigestSQL('example').includes('ORDER BY h COLLATE "C"'));
});
test('session canonicalization failure aborts and rolls back both endpoints',async()=>{
 const a=mock(),b=mock(); const query=b.query.bind(b); b.query=async q=>{if(q.includes('TimeZone'))throw Error('setting failed');return query(q);};
 await assert.rejects(verifyRecovery(a,b),/setting failed/);
 assert.equal(a.commands.at(-1),'ROLLBACK');assert.equal(b.commands.at(-1),'ROLLBACK');
 assert.ok(!a.commands.some(q=>q.includes('jsonb_agg')));
});

const catalogCategories=['columns','constraints','indexes','routines','triggers','sequences','views','policies','owners','grants','routine_grants'];
function catalogMock({different=false,invalid=false}={}){
 const client=mock();const query=client.query.bind(client);
 client.query=async q=>{if(q.includes("AS routine_grants")){client.commands.push(q);return {rows:[Object.fromEntries(catalogCategories.map(k=>[k,{n:'1',digest:invalid?'invalid':different&&k==='constraints'?'b'.repeat(64):digest}]))]};}return query(q);};return client;
}
test('exact catalog mode compares all categories in the read-only transaction',async()=>{
 const a=catalogMock(),b=catalogMock();const result=await verifyRecovery(a,b,{compareCatalog:true});
 assert.equal(result.complete,true);assert.equal(result.catalog.categories.length,11);assert.ok(result.catalog.categories.every(c=>c.matched));assert.ok(!JSON.stringify(result).includes(digest));
 assert.ok(a.commands.findIndex(q=>q.includes('AS routine_grants'))<a.commands.indexOf('COMMIT'));
 assert.ok(recoveryCatalogSQL().includes('pg_get_constraintdef'));
});
test('catalog mismatch fails verification without exposing digests',async()=>{
 const result=await verifyRecovery(catalogMock(),catalogMock({different:true}),{compareCatalog:true});assert.equal(result.complete,false);assert.deepEqual(result.catalog.categories.filter(c=>!c.matched).map(c=>c.category),['constraints']);
});
test('malformed catalog evidence rolls back and additive mode is rejected',async()=>{
 const a=catalogMock(),b=catalogMock({invalid:true});await assert.rejects(verifyRecovery(a,b,{compareCatalog:true}),/INVALID_CATALOG_DIGEST/);assert.equal(a.commands.at(-1),'ROLLBACK');assert.equal(b.commands.at(-1),'ROLLBACK');
 await assert.rejects(verifyRecovery(mock(),mock(),{compareCatalog:true,allowAdditionalTables:true}),/CATALOG_REQUIRES_EXACT_MODE/);
});
