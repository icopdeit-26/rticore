import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parsePostalCSV,source,version,resolveImportTarget,verifiedSourceSHA256,assertCanonicalProductionCodes,applyApprovedCrosswalk,confirmPostalTransaction} from '../scripts/import-postal-native.mjs';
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

test('known source conflict exclusion requires exact evidence and retained mapping',()=>{
 const retained=['PBD:92.05.06.2011','98486','96','Papua Barat Daya','PBD-05','Kabupaten Raja Ampat','PBD-05-06','Misool Timur','Usaha Jaya','Desa',version];
 const excluded=[...retained];excluded[0]='PBD:92.05.13.2009';excluded[1]='98485';excluded[7]='Misool Selatan';
 const mapping={old:retained[0],code:'96.03.06.2003',regency_name:'Kabupaten Raja Ampat',district_name:'Misool Timur',village_name:'Usaha Jaya',evidence_ref:'TEST-ONLY'};
 const exclusion={old:excluded[0],retain_old:retained[0],source_postal:'98485',retain_postal:'98486',code:mapping.code,reason:'TEST ONLY',evidence_refs:['https://example.com/a','https://example.com/b']};
 const doc={status:'approved',source_version:version,approval_ref:'TEST-ONLY',mappings:[mapping],exclusions:[exclusion]};
 const apply=d=>{const bytes=Buffer.from(JSON.stringify(d));return applyApprovedCrosswalk([retained,excluded],bytes,createHash('sha256').update(bytes).digest('hex'));};
 const actual=apply(doc);
 assert.equal(actual.rows.length,1);assert.equal(actual.rows[0][1],'98486');assert.deepEqual(actual.excluded,[excluded[0]]);
 assert.throws(()=>apply({...doc,exclusions:[]}),/coverage/);
 assert.throws(()=>apply({...doc,exclusions:[{...exclusion,source_postal:'98484'}]}),/unsupported/);
 assert.throws(()=>apply({...doc,exclusions:[{...exclusion,evidence_refs:[]}]}),/unsupported/);
 assert.throws(()=>apply({...doc,status:'candidate_not_approved'}),/Invalid/);
 assert.throws(()=>apply({...doc,mappings:[{...mapping,code:'96.03.06.2004'}]}),/does not match/);
});

import {parseAdministrativeReference,compareAdministrativeIdentities,assertNationalIdentityCoverage} from '../scripts/postal-national-identity-review.mjs';
test('national identity audit detects equal-count substitutions, type errors and missing customary villages',()=>{
 const bytes=Buffer.from("('11','Aceh'),('11.01','Kabupaten Example'),('11.01.01','Example'),('11.01.01.2001','A'),('11.01.01.1002','B'),('11.01.01.3003','C')");
 const expectedBlob=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
 const ref=parseAdministrativeReference(bytes,{expectedBlob,expectedCount:3});
 assert.equal(ref.get('11.01.01.3003').type,'Desa Adat');
 const row=(code,type)=>[code,'12345','11','Aceh','11.01','Kabupaten Example','11.01.01','Example','Test',type,version];
 const correct=[row('11.01.01.2001','Desa'),row('11.01.01.1002','Kelurahan'),row('11.01.01.3003','Desa Adat')];
 assert.doesNotThrow(()=>assertNationalIdentityCoverage(compareAdministrativeIdentities(correct,ref)));
 const bad=compareAdministrativeIdentities([correct[0],row('11.01.01.1002','Desa'),row('11.01.01.2004','Desa')],ref);
 assert.equal(bad.referenceCount,bad.candidateCount);
 assert.deepEqual(bad.referenceOnly,['11.01.01.3003']);
 assert.deepEqual(bad.candidateOnly,['11.01.01.2004']);
 assert.deepEqual(bad.typeMismatches,['11.01.01.1002']);
 assert.throws(()=>assertNationalIdentityCoverage(bad),/unresolved/);
 assert.throws(()=>compareAdministrativeIdentities([correct[0],correct[0]],ref),/Duplicate/);
 assert.throws(()=>parseAdministrativeReference(bytes,{expectedBlob:'0'.repeat(40),expectedCount:3}),/checksum/);
 assert.throws(()=>parseAdministrativeReference(bytes,{expectedBlob,expectedCount:4}),/coverage/);
});

import {selectRegional32,regional32Provinces} from '../scripts/import-postal-native.mjs';
test('regional32 explicitly excludes all six Papua provinces and rejects incomplete coverage',()=>{assert.equal(regional32Provinces.length,32);for(const code of ['91','92','93','94','95','96'])assert.ok(!regional32Provinces.includes(code));assert.throws(()=>selectRegional32([]),/coverage/);});

test('postal transaction boundary refuses rollback, missing tags and ambiguous errors',async()=>{
 const seen=[];
 const db={query:async command=>{seen.push(command);return {command};}};
 await confirmPostalTransaction(db,'BEGIN');
 await confirmPostalTransaction(db,'COMMIT');
 assert.deepEqual(seen,['BEGIN','COMMIT']);
 await assert.rejects(confirmPostalTransaction({query:async()=>({command:'ROLLBACK'})},'COMMIT'),/Unconfirmed postal transaction COMMIT/);
 await assert.rejects(confirmPostalTransaction({query:async()=>({})},'BEGIN'),/Unconfirmed postal transaction BEGIN/);
 await assert.rejects(confirmPostalTransaction({query:async()=>undefined},'COMMIT'),/Unconfirmed/);
 await assert.rejects(confirmPostalTransaction({query:async()=>{throw Error('connection lost')}},'COMMIT'),/connection lost/);
 await assert.rejects(confirmPostalTransaction(db,'ROLLBACK'),/Unsupported/);
});
