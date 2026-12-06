import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePostalCSV,source,version,resolveImportTarget,verifiedSourceSHA256} from '../scripts/import-postal-native.mjs';
test('source is immutable and incomplete CSV fails closed',()=>{
 assert.ok(source.includes(version));
 assert.throws(()=>parsePostalCSV('kode_wilayah,kode_pos\n123,40111\n'));
 assert.throws(()=>parsePostalCSV('kode_wilayah,kode_pos\n"bad'));
});

test('production import rejects staging configuration and requires source approval',()=>{
 const checksum=verifiedSourceSHA256;
 const env={
  RTICORE_POSTAL_IMPORT_SCOPE:'production',
  RTICORE_POSTAL_SOURCE_SHA256:checksum,
  RTICORE_POSTAL_PRODUCTION_DATABASE_URL:'postgresql://user:pw@prod.example/neondb?sslmode=verify-full',
  RTICORE_POSTAL_PRODUCTION_EXPECTED_HOST:'prod.example',
  RTICORE_POSTAL_PRODUCTION_EXPECTED_DATABASE:'neondb',
 };
 assert.throws(()=>resolveImportTarget('production',checksum,env),/approval/);
 const approved={...env,RTICORE_POSTAL_PRODUCTION_APPROVAL_REF:'CHG-TEST',RTICORE_POSTAL_PRODUCTION_APPROVED_SHA256:checksum};
 assert.equal(resolveImportTarget('production',checksum,approved).expectedDb,'neondb');
 for(const patch of [
  {RTICORE_POSTAL_IMPORT_SCOPE:'staging'},
  {RTICORE_POSTAL_PRODUCTION_APPROVED_SHA256:'wrong'},
  {RTICORE_POSTAL_PRODUCTION_EXPECTED_HOST:'staging.example'},
  {RTICORE_POSTAL_PRODUCTION_EXPECTED_DATABASE:'other'},
  {RTICORE_POSTAL_PRODUCTION_DATABASE_URL:'postgresql://user:pw@prod.example/neondb?sslmode=require'},
  {NODE_TLS_REJECT_UNAUTHORIZED:'0'}
 ])assert.throws(()=>resolveImportTarget('production',checksum,{...approved,...patch}));
 assert.throws(()=>resolveImportTarget('staging',checksum,approved));
});
test('existing staging import retains explicit target and strict TLS checks',()=>{
 const checksum=verifiedSourceSHA256;
 const env={RTICORE_POSTAL_IMPORT_SCOPE:'staging',RTICORE_POSTAL_SOURCE_SHA256:checksum,RTICORE_STAGING_DATABASE_URL:'postgresql://user:pw@staging.example/rehearsal?sslmode=verify-full',RTICORE_POSTAL_STAGING_EXPECTED_HOST:'staging.example',RTICORE_STAGING_EXPECTED_DATABASE:'rehearsal'};
 assert.equal(resolveImportTarget('staging',checksum,env).expectedDb,'rehearsal');
 assert.throws(()=>resolveImportTarget('production',checksum,env));
});
