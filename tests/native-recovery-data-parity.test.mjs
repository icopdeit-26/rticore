import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyRecovery,recoveryDigestSQL} from '../scripts/native-recovery-data-parity.mjs';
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
