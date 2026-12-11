import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {executeCamsScopedTransaction} from '../src/lib/postgres-cams-scope.ts';

// Real PostgreSQL, disposable CI only. No application records or credentials.
test('CAMS physical pool reuse, atomic rollback and contaminated connection disposal',async()=>{
 const e=process.env;
 assert.equal(e.CI,'true');assert.equal(e.PGHOST,'127.0.0.1');assert.equal(e.PGPORT,'5432');
 assert.equal(e.PGUSER,'cams_ci');assert.equal(e.PGDATABASE,'cams_docking_ci');
 assert.ok(!e.PGSERVICE&&!e.PGHOSTADDR&&!e.PGOPTIONS);
 const pool=new pg.Pool({host:'127.0.0.1',port:5432,user:'cams_ci',database:'cams_docking_ci',password:e.PGPASSWORD,ssl:false,max:1,connectionTimeoutMillis:5000,statement_timeout:10000});
 const scope={tenant:'defendit360',source:'v247-source-a',entity:'v247-entity-a'};
 const other={...scope,source:'v247-source-b',entity:'v247-entity-b'};
 const probe="SELECT pg_backend_pid() AS pid,current_database() AS db,current_user AS role,session_user AS login,nullif(current_setting('rticore.tenant_id',true),'') AS tenant,nullif(current_setting('rticore.legal_entity_id',true),'') AS entity,nullif(current_setting('rticore.cams_source_tenant_id',true),'') AS source,nullif(current_setting('rticore.report_owner_email',true),'') AS owner";
 const clean=async(pid)=>{
  const row=(await pool.query(probe)).rows[0];
  assert.equal(row.pid,pid);for(const key of ['tenant','entity','source','owner'])assert.equal(row[key],null);
 };
 const authorized=async q=>{const r=(await q(probe)).rows[0];return r.db==='cams_docking_ci'&&r.role==='cams_ci'&&r.login==='cams_ci';};
 try{
  const base=(await pool.query(probe)).rows[0];
  assert.equal(base.db,'cams_docking_ci');assert.equal(base.role,'cams_ci');assert.equal(base.login,'cams_ci');
  await clean(base.pid);
  await pool.query('CREATE TEMP TABLE v247_atomic_fixture(id text PRIMARY KEY) ON COMMIT PRESERVE ROWS');
  await executeCamsScopedTransaction(pool,scope,scope,authorized,async q=>{
   const r=(await q(probe)).rows[0];assert.equal(r.pid,base.pid);assert.equal(r.tenant,scope.tenant);assert.equal(r.entity,scope.entity);assert.equal(r.source,scope.source);
   await q('INSERT INTO v247_atomic_fixture VALUES ($1)',['committed']);
  });
  await clean(base.pid);
  await assert.rejects(executeCamsScopedTransaction(pool,other,other,authorized,async q=>{
   const r=(await q(probe)).rows[0];assert.equal(r.pid,base.pid);assert.equal(r.entity,other.entity);assert.equal(r.source,other.source);
   await q('INSERT INTO v247_atomic_fixture VALUES ($1)',['rolled-back']);
   throw Error('synthetic failure');
  }),/synthetic failure/);
  await clean(base.pid);
  assert.deepEqual((await pool.query('SELECT id FROM v247_atomic_fixture ORDER BY id')).rows,[{id:'committed'}]);
  let worked=false;
  await assert.rejects(executeCamsScopedTransaction(pool,scope,scope,async()=>false,async()=>{worked=true;}),/SCOPE_DENIED/);
  assert.equal(worked,false);await clean(base.pid);
  // A successful callback cannot silently change the authorized scope and commit.
  for(const key of ['rticore.tenant_id','rticore.legal_entity_id','rticore.cams_source_tenant_id','rticore.report_owner_email']){
   const original=(await pool.query(probe)).rows[0].pid;
   await assert.rejects(executeCamsScopedTransaction(pool,scope,scope,authorized,async q=>{
    await q("SELECT set_config($1,'wrong-scope',true)",[key]);
   }),/CAMS_SCOPE_CHANGED/);
   const replacement=(await pool.query(probe)).rows[0].pid;
   assert.notEqual(replacement,original);await clean(replacement);
  }
  const beforeContamination=(await pool.query(probe)).rows[0].pid;
  await pool.query("SELECT set_config('rticore.cams_source_tenant_id','synthetic-contamination',false)");
  await assert.rejects(executeCamsScopedTransaction(pool,scope,scope,authorized,async()=>{worked=true;}),/POOL_CONTAMINATED/);
  assert.equal(worked,false);
  const fresh=(await pool.query(probe)).rows[0];assert.notEqual(fresh.pid,beforeContamination);await clean(fresh.pid);
  assert.equal((await pool.query("SELECT to_regclass('pg_temp.v247_atomic_fixture') IS NULL AS absent")).rows[0].absent,true);
 }finally{await pool.end();}
});
