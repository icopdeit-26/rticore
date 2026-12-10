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
