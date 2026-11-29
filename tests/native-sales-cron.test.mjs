import test from 'node:test';import assert from 'node:assert/strict';
import {runSalesCron,statements,SALES_CRON_TENANT} from '../automation/sales-cron/native-postgres.mjs';
test('all 8 legacy alert rules are native idempotent PostgreSQL inserts',()=>{assert.equal(statements.length,8);for(const sql of statements){assert.match(sql,/^INSERT INTO rticore_sales_activity_alerts/);assert.match(sql,/ON CONFLICT \(alert_key\) DO NOTHING$/);assert.doesNotMatch(sql,/INSERT OR IGNORE|printf\(/);}});
function fake({locked=true,failAt=-1}={}){const seen=[],bindings=[];return {seen,bindings,async query(sql,args){seen.push(sql);if(sql.startsWith('INSERT'))bindings.push(args);if(sql.includes('pg_try_advisory'))return {rows:[{acquired:locked}]};if(sql===statements[failAt])throw Error('synthetic failure');return {rowCount:sql.startsWith('INSERT')?1:0};}};}
test('all writes commit together and concurrent runs skip safely',async()=>{const a=fake();assert.deepEqual(await runSalesCron(a),{skipped:false,inserted:8});assert.equal(a.seen[0],'BEGIN');assert.equal(a.seen.at(-1),'COMMIT');const b=fake({locked:false});assert.deepEqual(await runSalesCron(b),{skipped:true,inserted:0});assert.ok(!b.seen.some(x=>x.startsWith('INSERT')));assert.equal(b.seen.at(-1),'ROLLBACK');});
test('failure rolls back the batch',async()=>{const a=fake({failAt:3});await assert.rejects(runSalesCron(a));assert.equal(a.seen.at(-1),'ROLLBACK');assert.ok(!a.seen.includes('COMMIT'));});

test('native cron preserves source tenant scope and active sales recipient guards',async()=>{
 const {readFileSync}=await import('node:fs');const canonical=readFileSync(new URL('../src/lib/sales-workflow.ts',import.meta.url),'utf8');
 assert.ok(canonical.includes("export const TENANT='"+SALES_CRON_TENANT+"'"));
 for(const sql of statements)assert.match(sql,/WHERE (?:t|s|p)\.tenant_id=\$1 AND/);
 for(const sql of statements.slice(0,3)){assert.match(sql,/lower\(owner\.email\)=lower\([ts]\.owner_email\)/);assert.match(sql,/owner\.active=1 AND owner\.role IN \('sales','admin'\)/);}
 const a=fake();await runSalesCron(a);assert.deepEqual(a.bindings,Array.from({length:8},()=>[SALES_CRON_TENANT]));
});
