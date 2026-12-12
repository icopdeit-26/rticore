// CI-only evidence against the fixed disposable loopback database. No production credentials.
import assert from 'node:assert/strict';
import {Client} from 'pg';
import {resolveImportTarget,verifiedSourceSHA256,regional32Provinces,version} from './import-postal-native.mjs';
const fixed='postgresql://postal_ci:postal_ci_fixture@127.0.0.1:55432/rticore_postal_ci?sslmode=verify-full';
assert.equal(process.env.CI,'true');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RTICORE_STAGING_DATABASE_URL,fixed);
assert.equal(process.env.RTICORE_POSTAL_STAGING_EXPECTED_HOST,'127.0.0.1');
assert.equal(process.env.RTICORE_STAGING_EXPECTED_DATABASE,'rticore_postal_ci');
assert.ok(process.env.NODE_EXTRA_CA_CERTS);
const target=resolveImportTarget('staging',verifiedSourceSHA256);
const db=new Client({connectionString:target.connectionString,ssl:{rejectUnauthorized:true}});
await db.connect();
try{
 await db.query('BEGIN READ ONLY');
 const id=(await db.query("SELECT current_database() AS db,current_user AS actor,session_user AS login,(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS tls")).rows[0];
 assert.deepEqual(id,{db:'rticore_postal_ci',actor:'postal_ci',login:'postal_ci',tls:true});
 const s=(await db.query(`SELECT count(*)::int AS areas,count(DISTINCT region_code)::int AS identities,count(DISTINCT postal_code)::int AS codes,array_agg(DISTINCT province_code ORDER BY province_code) AS provinces,count(*) FILTER(WHERE source_version<>$1)::int AS invalid_version,count(*) FILTER(WHERE left(region_code,2)<>province_code OR left(region_code,5)<>regency_code OR left(region_code,8)<>district_code OR substring(region_code,10,1)<>CASE WHEN village_kind='Kelurahan' THEN '1' ELSE '2' END)::int AS invalid_hierarchy FROM rticore_postal_areas`,[version+':regional32'])).rows[0];
 assert.deepEqual(s,{areas:76365,identities:76365,codes:9790,provinces:regional32Provinces,invalid_version:0,invalid_hierarchy:0});
 const l=(await db.query("SELECT count(*)::int AS codes,sum(village_count)::int AS total,count(*) FILTER(WHERE jsonb_array_length(areas_json::jsonb)<>village_count OR source_version<>$1)::int AS invalid FROM rticore_postal_lookup",[version+':regional32'])).rows[0];
 assert.deepEqual(l,{codes:9790,total:76365,invalid:0});
 const parity=(await db.query(`WITH expanded AS (SELECT l.postal_code AS lookup_code,x.* FROM rticore_postal_lookup l CROSS JOIN LATERAL jsonb_to_recordset(l.areas_json::jsonb) AS x(region_code text,postal_code text,province_code text,province_name text,regency_code text,regency_name text,district_code text,district_name text,village_name text,village_kind text)) SELECT (SELECT count(*)::int FROM expanded) AS total,count(*) FILTER(WHERE a.region_code IS NULL OR e.region_code IS NULL OR ROW(e.lookup_code,e.postal_code,e.province_code,e.province_name,e.regency_code,e.regency_name,e.district_code,e.district_name,e.village_name,e.village_kind) IS DISTINCT FROM ROW(a.postal_code,a.postal_code,a.province_code,a.province_name,a.regency_code,a.regency_name,a.district_code,a.district_name,a.village_name,a.village_kind))::int AS mismatches FROM expanded e FULL JOIN rticore_postal_areas a USING(region_code)`)).rows[0];
 assert.deepEqual(parity,{total:76365,mismatches:0});
 const regional=(await db.query('SELECT singleton,status,source_version,row_count,province_count,postal_count FROM rticore_postal_regional_state')).rows;
 assert.deepEqual(regional,[{singleton:1,status:'regional_ready',source_version:version+':regional32',row_count:76365,province_count:32,postal_count:9790}]);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM rticore_postal_import_state')).rows[0].n,0);
 for(const [postal,name,code] of [['40111','Braga','32.73.19.1001'],['42117','Cipare','36.73.01.1002']]){
  assert.equal((await db.query('SELECT count(*)::int AS n FROM rticore_postal_areas WHERE postal_code=$1 AND village_name=$2 AND region_code=$3',[postal,name,code])).rows[0].n,1);
 }
 assert.equal((await db.query("SELECT count(*)::int AS n FROM rticore_postal_lookup WHERE postal_code='98486'")).rows[0].n,0);
 await db.query('COMMIT');
 console.log(JSON.stringify({result:'regional32-ci-acceptance-pass',tls:true,areas:s.areas,postalCodes:s.codes,provinces:s.provinces.length,jsonParity:true,nationalReady:false}));
}catch(e){await db.query('ROLLBACK');throw e;}finally{await db.end();}
