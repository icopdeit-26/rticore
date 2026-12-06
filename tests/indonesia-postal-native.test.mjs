import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parsePostalCSV,source,version,resolveImportTarget,verifiedSourceSHA256,assertCanonicalProductionCodes,applyApprovedCrosswalk} from '../scripts/import-postal-native.mjs';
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

test('approved crosswalk requires full coverage, immutable checksum and unique canonical targets',()=>{
 const row=['PBD:92.01.08.2002','98441','96','Papua Barat Daya','PBD-01','Kabupaten Sorong','PBD-01-08','Klamono','Klamono (Klamano)','Desa',version];
 const mapping={old:row[0],code:'96.01.06.2002',regency_name:'Kabupaten Sorong',district_name:'Klamono',village_name:'Klamono',evidence_ref:'TEST-FIXTURE'};
 const doc={status:'approved',source_version:version,approval_ref:'TEST-ONLY',mappings:[mapping]};
 const encode=d=>Buffer.from(JSON.stringify(d));
 const hash=b=>createHash('sha256').update(b).digest('hex');
 const apply=(d,rows=[row])=>{const b=encode(d);return applyApprovedCrosswalk(rows,b,hash(b));};
 const actual=apply(doc);
 assert.equal(actual.rows[0][0],mapping.code);
 assert.equal(actual.rows[0][4],'96.01');
 assert.equal(actual.rows[0][6],'96.01.06');
 assert.equal(actual.rows[0][1],'98441');
 assert.equal(actual.rows[0][10],actual.releaseVersion);
 assert.equal(row[0],'PBD:92.01.08.2002');
 assert.throws(()=>applyApprovedCrosswalk([row],encode(doc),'0'.repeat(64)),/checksum/);
 assert.throws(()=>apply({...doc,status:'candidate'}),/Invalid/);
 assert.throws(()=>apply({...doc,mappings:[]}),/coverage/);
 assert.throws(()=>apply({...doc,mappings:[{...mapping,code:'96.01.06.1002'}]}),/inconsistent/);
 assert.throws(()=>apply({...doc,mappings:[{...mapping,evidence_ref:''}]}),/Invalid/);
 const second=[...row];second[0]='PBD:92.01.08.2003';
 assert.throws(()=>apply({...doc,mappings:[mapping,{...mapping,old:second[0]}]},[row,second]),/duplicate target/);
});
