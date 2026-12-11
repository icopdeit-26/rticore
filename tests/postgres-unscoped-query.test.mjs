import test from 'node:test';
import assert from 'node:assert/strict';
import {executeUnscopedQuery} from '../src/lib/postgres-unscoped-query.ts';
const clean={tenant:null,entity:null,owner:null,source:null};
function fixture({before=clean,after=clean,fail='',rollbackFails=false}={}){
 const calls=[];let check=0,release;
 return {calls,release:()=>release,pool:{async connect(){return {async query(sql,args){
  calls.push({sql,args});
  const text=typeof sql==='string'?sql:sql.text;
  if(text===fail||(rollbackFails&&text==='ROLLBACK'))throw Error('synthetic failure');
  if(text.includes('current_setting'))return {rows:[check++===0?before:after]};
  return {rows:[{n:42}],rowCount:1};
 },release(error){release={error};}};}}};
}
test('generic query rejects four inherited scopes before business SQL and discards client',async()=>{
 for(const key of Object.keys(clean)){
  const f=fixture({before:{...clean,[key]:'synthetic-contamination'}});
  await assert.rejects(executeUnscopedQuery(f.pool,'SELECT 42 AS n'),/UNSCOPED_POOL_CONTAMINATED/);
  assert.equal(f.calls.length,3);assert.equal(f.calls.at(-1).sql,'ROLLBACK');assert.ok(f.release().error instanceof Error);
 }
 const f=fixture({before:{tenant:null,entity:null,owner:null}});
 await assert.rejects(executeUnscopedQuery(f.pool,'SELECT 42 AS n'),/UNSCOPED_POOL_CONTAMINATED/);
});
test('generic query returns parameterized result and commits only with clean scope',async()=>{
 const f=fixture();assert.deepEqual(await executeUnscopedQuery(f.pool,'SELECT $1 AS n',[42]),{rows:[{n:42}],rowCount:1});
 assert.deepEqual(f.calls[2],{sql:{text:'SELECT $1 AS n',values:[42],queryMode:'extended'},args:undefined});assert.equal(f.calls.at(-1).sql,'COMMIT');assert.equal(f.release().error,undefined);
});
test('generic scope mutation, failed transaction boundaries and rollback fail closed',async()=>{
 for(const key of Object.keys(clean)){
  const f=fixture({after:{...clean,[key]:'synthetic-change'}});
  await assert.rejects(executeUnscopedQuery(f.pool,'SELECT 42'),/UNSCOPED_QUERY_SCOPE_CHANGED/);
  assert.equal(f.calls.at(-1).sql,'ROLLBACK');assert.ok(f.release().error);
 }
 for(const opts of [{fail:'BEGIN'},{fail:'COMMIT'},{fail:'SELECT 42',rollbackFails:true}]){
  const f=fixture(opts);await assert.rejects(executeUnscopedQuery(f.pool,'SELECT 42'));assert.ok(f.release().error);
 }
 const f=fixture();await assert.rejects(executeUnscopedQuery(f.pool,'COMMIT'),/UNSCOPED_QUERY_KIND_DENIED/);assert.equal(f.calls.length,0);
});

test('generic zero-parameter query always requests extended protocol',async()=>{
 const f=fixture();await executeUnscopedQuery(f.pool,'SELECT 42;');assert.deepEqual(f.calls[2],{sql:{text:'SELECT 42;',values:[],queryMode:'extended'},args:undefined});
});
