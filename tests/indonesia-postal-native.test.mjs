import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePostalCSV,source,version,resolveImportTarget,verifiedSourceSHA256,assertCanonicalProductionCodes} from '../scripts/import-postal-native.mjs';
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

test('production master rejects synthetic codes and inconsistent hierarchy',()=>{
 const valid=['96.01.01.1001','98411','96','Papua Barat Daya','96.01','Kabupaten Sorong','96.01.01','Aimas','Example','Kelurahan',version];
 assert.doesNotThrow(()=>assertCanonicalProductionCodes([valid]));
 const synthetic=[...valid];synthetic[0]='PBD:92.01.01.1001';
 assert.throws(()=>assertCanonicalProductionCodes([synthetic]),/noncanonical/);
 const wrongParent=[...valid];wrongParent[4]='96.02';
 assert.throws(()=>assertCanonicalProductionCodes([wrongParent]),/noncanonical/);
});
