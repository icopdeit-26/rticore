import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {executeUnscopedQuery} from '../src/lib/postgres-unscoped-query.ts';
test('PostgreSQL generic query rejects every persistent scope and rolls back a scope mutation',async()=>{
 assert.equal(process.env.CI,'true');
 const url=process.env.RTICORE_ATOMIC_TEST_URL;
 assert.equal(url,'postgresql://rticore_ci:rticore_ci_only@127.0.0.1:5432/rticore_atomic_ci');
 const pool=new pg.Pool({connectionString:url,max:1});
 const keys=['rticore.tenant_id','rticore.legal_entity_id','rticore.report_owner_email','rticore.cams_source_tenant_id'];
 try{
  for(const key of keys){
   await pool.query("SELECT set_config($1,'synthetic-contamination',false)",[key]);
   await assert.rejects(executeUnscopedQuery(pool,'SELECT 1/0'),/UNSCOPED_POOL_CONTAMINATED/);
   assert.equal((await executeUnscopedQuery(pool,'SELECT $1::int AS n',[42])).rows[0].n,42);
   await assert.rejects(executeUnscopedQuery(pool,"SELECT set_config($1,'synthetic-change',true)",[key]),/UNSCOPED_QUERY_SCOPE_CHANGED/);
   assert.equal((await pool.query("SELECT nullif(current_setting($1,true),'') AS value",[key])).rows[0].value,null);
  }
 }finally{await pool.end();}
});

test('PostgreSQL refuses multi-statement generic work before execution, including without parameters',async()=>{
 assert.equal(process.env.CI,'true');assert.equal(process.env.RTICORE_ATOMIC_TEST_URL,'postgresql://rticore_ci:rticore_ci_only@127.0.0.1:5432/rticore_atomic_ci');
 const pool=new pg.Pool({connectionString:process.env.RTICORE_ATOMIC_TEST_URL,max:1});
 try{
  await pool.query('CREATE TEMP TABLE v311_single_query_probe(id int PRIMARY KEY)');
  for(const [sql,args] of [['INSERT INTO v311_single_query_probe VALUES (1); SELECT 2',undefined],['INSERT INTO v311_single_query_probe VALUES ($1); SELECT 2',[1]]]){
   await assert.rejects(executeUnscopedQuery(pool,sql,args),err=>err?.code==='42601');
   assert.equal((await pool.query('SELECT count(*)::int AS n FROM v311_single_query_probe')).rows[0].n,0);
  }
  assert.equal((await executeUnscopedQuery(pool,"SELECT 'literal;semicolon' AS value;")).rows[0].value,'literal;semicolon');
  assert.equal((await executeUnscopedQuery(pool,'INSERT INTO v311_single_query_probe VALUES ($1) RETURNING id',[3])).rows[0].id,3);
 }finally{await pool.end();}
});
