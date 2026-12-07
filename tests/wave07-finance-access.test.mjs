import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
const read=p=>fs.readFileSync(p,'utf8');
test('Finance denies unknown menu instead of silently using F01',()=>{
 const s=read('src/app/finance/[menuId]/page.tsx');assert.match(s,/if \(!matched\) notFound\(\)/);assert.doesNotMatch(s,/RTI_FINANCE_MENUS\[0\]/);
});
test('CAMS Inbox uses independent scope even when primary finance API is held',()=>{
 const s=read('src/components/finance/RTIFinanceWorkstation.tsx');assert.ok(s.indexOf('<CamsFinanceInbox')<s.indexOf('{!payload ?'));
 assert.match(s,/authorizedMenus \? authorizedMenus.includes\(m.id\) : m.id === 'F25'/);
 assert.match(s,/if \(actionRef.current \|\| !payload \|\| !selectedEntity \|\| loading\) return/);
 assert.match(s,/aria-current=\{active \? 'page' : undefined\}/);
 assert.match(read('src/app/api/finance/cams-inbox/route.ts'),/camsInboxScope/);
 assert.match(read('src/app/api/finance/route.ts'),/Finance production scope certification pending/);
 assert.match(read('src/app/erp/general-ledger/page.tsx'),/href="\/finance\/F25"/);
});

test('tenant-wide FX master scope checks every active entity and requires explicit approved assignments',async()=>{
 const {DatabaseSync}=await import('node:sqlite');
 const code=read('src/app/api/finance/route.ts');
 const expression=code.match(/const scopeGuard=(.*);/)[1];
 const guard=approving=>new Function('approving','return '+expression)(approving);
 const db=new DatabaseSync(':memory:');
 try{
  db.exec("CREATE TABLE rticore_erp_org_units(tenant_id TEXT,id TEXT,kind TEXT,active INTEGER); CREATE TABLE rticore_finance_role_assignments(tenant_id TEXT,legal_entity_id TEXT,email TEXT,status TEXT,business_unit_id TEXT,department_id TEXT,finance_role TEXT); INSERT INTO rticore_erp_org_units VALUES ('t','a','legal_entity',1),('t','b','legal_entity',1),('t','c','legal_entity',0),('other','x','legal_entity',1);");
  const grant=(entity,email,role,status='approved',unit=null)=>db.prepare('INSERT INTO rticore_finance_role_assignments VALUES (?,?,?,?,?,NULL,?)').run('t',entity,email,status,unit,role);
  const allowed=(email,approving)=>db.prepare('SELECT CASE WHEN ('+guard(approving)+') THEN 1 ELSE 0 END AS allowed').get('t','t',email).allowed;
  grant('a','maker@test.invalid','financial_controller');
  assert.equal(allowed('maker@test.invalid',false),0);
  grant('b','maker@test.invalid','financial_controller','pending');
  assert.equal(allowed('maker@test.invalid',false),0);
  grant('b','maker@test.invalid','financial_controller','approved','BU');
  assert.equal(allowed('maker@test.invalid',false),0);
  grant('b','maker@test.invalid','financial_controller');
  assert.equal(allowed('maker@test.invalid',false),1);
  grant('a','checker@test.invalid','cfo');grant('b','checker@test.invalid','cfo');
  assert.equal(allowed('checker@test.invalid',true),1);
  assert.equal(allowed('checker@test.invalid',false),0);
  assert.equal(allowed('unknown@test.invalid',true),0);
  assert.match(code,/row\.created_by\.toLowerCase\(\)!==email\.toLowerCase\(\)/);
  assert.match(code,/FX_RATE_APPROVE/);
  assert.match(code,/status='draft' AND lower\(created_by\)<>\?/);
  assert.match(code,/Finance production scope certification pending/);
 }finally{db.close();}
});
