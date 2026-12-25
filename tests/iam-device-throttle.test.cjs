// Availability and correctness of login throttling on real PostgreSQL. Synthetic identities only.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomBytes}=require('node:crypto'),{Pool}=require('pg'),{buildSync}=require('esbuild');
const url=process.env.RTICORE_ATOMIC_TEST_URL,live=process.env.CI==='true'&&url==='postgresql://rticore_ci:rticore_ci_only@127.0.0.1:5432/rticore_atomic_ci';

function build(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'iam-throttle-'));
 buildSync({entryPoints:['src/lib/business-iam.ts','src/lib/business-iam-crypto.ts','src/lib/iam-device-trust.ts','src/lib/iam-security-log.ts','src/lib/admin-business-iam.ts'],bundle:true,platform:'node',format:'cjs',outdir:dir,logLevel:'silent'});
 return {dir,load:n=>require(path.join(dir,n+'.js'))};
}

test('device marker is bound to one account, tamper-evident and time-limited',()=>{
 const {dir,load}=build(),key=randomBytes(32);
 try{
  const d=load('iam-device-trust'),now=1_800_000_000_000,email='qa@example.invalid';
  const marker=d.issueDeviceMarker(email,now,key),cookie=v=>d.DEVICE_COOKIE+'='+v;
  assert.ok(d.trustedDevice(cookie(marker),email,now,key));
  // Random base64url can contain any short word by chance, so check the exact shape and whole encodings.
  assert.match(marker,/^[A-Za-z0-9_-]{22}\.\d{10}\.[A-Za-z0-9_-]{43}$/);
  for(const form of ['utf8','base64url','hex'])assert.ok(!marker.includes(Buffer.from(email).toString(form)),form);
  assert.equal(d.trustedDevice(cookie(marker),'other@example.invalid',now,key),null);
  assert.equal(d.trustedDevice(cookie(marker),email,now,randomBytes(32)),null);
  assert.equal(d.trustedDevice(cookie(marker),email,now+(d.DEVICE_TTL_SECONDS+1)*1000,key),null);
  const [nonce,exp,sig]=marker.split('.');
  assert.equal(d.trustedDevice(cookie([nonce,String(Number(exp)+1),sig].join('.')),email,now,key),null);
  assert.equal(d.trustedDevice(cookie([nonce,exp,(sig[0]==='A'?'B':'A')+sig.slice(1)].join('.')),email,now,key),null);
  assert.equal(d.trustedDevice(cookie(marker)+'; '+cookie(marker),email,now,key),null);
  for(const bad of [null,'','x=1',cookie('a.b.c'),cookie('')])assert.equal(d.trustedDevice(bad,email,now,key),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('failed-login telemetry is pseudonymous and flood-bounded',()=>{
 const {dir,load}=build();process.env.RTICORE_IAM_ENCRYPTION_KEY=randomBytes(32).toString('base64');
 try{
  const l=load('iam-security-log'),lines=[],write=x=>lines.push(x),email='person@example.invalid';
  for(let i=0;i<50;i++)l.recordIamSecurityEvent('login_rejected',email,1000+i,write);
  assert.equal(lines.length,1);
  l.recordIamSecurityEvent('login_rejected',email,1000+61_000,write);
  assert.equal(lines.length,2);assert.match(lines[1],/"repeated":49/);
  assert.ok(lines.every(x=>!x.includes('person')&&!x.includes('example.invalid')));
  for(let i=0;i<5000;i++)l.recordIamSecurityEvent('login_rejected','u'+i+'@example.invalid',5000,write);
  assert.ok(lines.length<=502,'bounded distinct subjects per window');
 }finally{delete process.env.RTICORE_IAM_ENCRYPTION_KEY;fs.rmSync(dir,{recursive:true,force:true});}
});

test('anonymous traffic cannot lock out known devices, enrollment or administrator step-up',{skip:!live&&'disposable CI PostgreSQL required'},async()=>{
 const {dir,load}=build(),schema='thr_'+randomBytes(8).toString('hex'),root=new Pool({connectionString:url,max:1});let pool;
 try{
  const iam=load('business-iam'),c=load('business-iam-crypto'),d=load('iam-device-trust'),admin=load('admin-business-iam');
  process.env.RTICORE_IAM_ENCRYPTION_KEY=randomBytes(32).toString('base64');
  await root.query('CREATE SCHEMA '+schema);pool=new Pool({connectionString:url,max:4,options:'-c search_path='+schema});
  await pool.query("CREATE TABLE rticore_members(email text PRIMARY KEY,active bigint NOT NULL,role text NOT NULL DEFAULT 'admin')");
  await pool.query(fs.readFileSync('deployment/hostinger/migrations/0062_business_iam.sql','utf8'));
  const db={prepare(sql){let i=0;sql=sql.replace(/\?/g,()=>'$'+(++i));return {bind(...a){return {first:async()=>(await pool.query(sql,a)).rows[0]||null,run:async()=>pool.query(sql,a)};}};}};
  const email='owner@example.invalid',seed=randomBytes(20),password='synthetic long password 123';
  await pool.query('INSERT INTO rticore_members(email,active) VALUES($1,1)',[email]);
  await pool.query('INSERT INTO rticore_iam_credentials(email,totp_cipher,password_hash,enrolled_at) VALUES($1,$2,$3,now())',[email,c.encryptSeed(seed,email),await c.hashPassword(password)]);
  const code=()=>c.totpCode(seed,Math.floor(Date.now()/30000)),cookie=d.DEVICE_COOKIE+'='+d.issueDeviceMarker(email);
  const freeReplay=()=>pool.query('UPDATE rticore_iam_credentials SET last_totp_step=-1');

  // Targeted guessing: the unknown-device budget closes, the known device still signs in.
  for(let i=0;i<5;i++)assert.equal((await iam.loginBusinessResult(db,email,'attacker guess 00'+i,'000000')).status,'rejected');
  assert.equal((await iam.loginBusinessResult(db,email,password,code())).status,'rate_limited');
  assert.equal((await iam.loginBusinessResult(db,email,password,code(),cookie)).status,'verified');

  // Requests already blocked for one identity must not spend the shared ceiling.
  const spent=async()=>Number((await pool.query("SELECT attempts FROM rticore_iam_rate WHERE bucket='global:login'")).rows[0].attempts);
  const before=await spent();for(let i=0;i<20;i++)assert.equal(await iam.rateAllowed(db,'login',email),false);assert.equal(await spent(),before);

  // Distributed flood: exhaust the anonymous ceiling regardless of the current minute boundary.
  await pool.query("UPDATE rticore_iam_rate SET attempts=120,window_id=floor(extract(epoch from statement_timestamp())/60)::bigint+1 WHERE bucket='global:login'");
  assert.equal((await iam.loginBusinessResult(db,'someone@example.invalid',password,code())).status,'rate_limited');
  await freeReplay();
  assert.equal((await iam.loginBusinessResult(db,email,password,code(),cookie)).status,'verified');
  assert.equal(await iam.rateAllowed(db,'invite',c.newToken(),'enroll'),true);
  await freeReplay();
  assert.equal(await admin.adminIamStepUpResult(db,email,password,code()),'verified');

  // The marker is a throttle hint only: it neither replaces a factor nor is unlimited.
  await pool.query("DELETE FROM rticore_iam_rate");await freeReplay();
  assert.equal((await iam.loginBusinessResult(db,email,'attacker guess 001',code(),cookie)).status,'rejected');
  assert.equal((await iam.loginBusinessResult(db,email,password,'000000',cookie)).status,'rejected');
  for(let i=0;i<8;i++)assert.equal((await iam.loginBusinessResult(db,email,'attacker guess 00'+i,'000000',cookie)).status,'rejected');
  assert.equal((await iam.loginBusinessResult(db,email,password,code(),cookie)).status,'rate_limited');
  assert.equal((await pool.query("SELECT count(*)::int n FROM rticore_iam_rate WHERE bucket !~ '^(login|login-device|invite|admin-iam):[0-9a-f]{4}$|^global:(login|enroll|known)$'")).rows[0].n,0);
 }finally{delete process.env.RTICORE_IAM_ENCRYPTION_KEY;await pool?.end();await root.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await root.end();fs.rmSync(dir,{recursive:true,force:true});}
});
