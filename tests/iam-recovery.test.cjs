// Self-service recovery on real PostgreSQL. Synthetic identities only; never a production database.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomBytes}=require('node:crypto'),{Pool}=require('pg'),{buildSync}=require('esbuild');
const url=process.env.RTICORE_ATOMIC_TEST_URL,live=process.env.CI==='true'&&url==='postgresql://rticore_ci:rticore_ci_only@127.0.0.1:5432/rticore_atomic_ci';
const read=p=>fs.readFileSync(p,'utf8');

function build(){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'iam-recovery-'));
 buildSync({entryPoints:['src/lib/iam-recovery.ts','src/lib/business-iam.ts','src/lib/business-iam-crypto.ts'],bundle:true,platform:'node',format:'cjs',outdir:dir,logLevel:'silent'});
 return {dir,load:n=>require(path.join(dir,n+'.js'))};
}

test('codes are high-entropy, tolerant to typing, bound to one account and keyed',()=>{
 const {dir,load}=build();
 try{
  const r=load('iam-recovery'),key=randomBytes(32),raw='ABCDEFGH2345WXYZ';
  assert.equal(r.formatRecoveryCode(raw),'ABCD-EFGH-2345-WXYZ');
  for(const typed of [raw,'abcd-efgh-2345-wxyz',' ABCD EFGH 2345 WXYZ '])assert.equal(r.normalizeRecoveryCode(typed),raw);
  for(const bad of [null,'',raw+'A','ABCD-EFGH-1890-WXYZ',{},'A'.repeat(65)])assert.equal(r.normalizeRecoveryCode(bad),null);
  const h=r.recoveryCodeHash('a@example.invalid',raw,key);
  assert.match(h,/^[0-9a-f]{64}$/);assert.notEqual(h,r.recoveryCodeHash('b@example.invalid',raw,key));assert.notEqual(h,r.recoveryCodeHash('a@example.invalid',raw,randomBytes(32)));
  assert.equal(r.recoveryEnabled({}),false);assert.equal(r.recoveryEnabled({RTICORE_IAM_RECOVERY_ENABLED:'true'}),false);assert.equal(r.recoveryEnabled({RTICORE_IAM_RECOVERY_ENABLED:'1'}),true);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('new-authenticator ticket is sealed, tamper-evident and expires',()=>{
 const {dir,load}=build();
 try{
  const r=load('iam-recovery'),key=randomBytes(32),now=1_800_000_000_000,seed=randomBytes(20).toString('base64');
  const sealed=r.sealTicket({e:'a@example.invalid',s:seed,c:'f'.repeat(64),v:'v',x:now/1000+600},key);
  assert.equal(r.openTicket(sealed,now,key).s,seed);
  assert.equal(Buffer.from(sealed,'base64url').includes(Buffer.from('a@example.invalid')),false,'content is encrypted');
  assert.equal(r.openTicket(sealed,now+601_000,key),null);assert.equal(r.openTicket(sealed,now,randomBytes(32)),null);
  const raw=Buffer.from(sealed,'base64url');raw[raw.length>>1]^=1;assert.equal(r.openTicket(raw.toString('base64url'),now,key),null);
  for(const bad of [null,'','x','A'.repeat(80),'A'.repeat(1401)])assert.equal(r.openTicket(bad,now,key),null);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('recovery is off by default, additive in the database and never logs secrets',()=>{
 const route=read('src/app/api/business-auth/route.ts'),lib=read('src/lib/iam-recovery.ts'),sql=read('deployment/hostinger/migrations/0094_business_iam_recovery.sql');
 assert.match(route,/recoveryActions\.includes\(String\(body\.action\)\)&&!recoverable\)return json\([^\n]+404\)/);
 assert.match(route,/recoverable\?await issueInitialRecoveryCodes/);
 assert.doesNotMatch(lib,/console\./);assert.doesNotMatch(lib,/loginBusiness|SESSION_COOKIE|expires_at\) SELECT/,'recovery must not create sessions');
 assert.doesNotMatch(sql,/\b(TRUNCATE|DROP TABLE|DELETE FROM|UPDATE)\b/i);
 assert.match(read('src/app/account/security/page.tsx'),/if\(!auth\.ok\)redirect\('\/login'\)/);
 for(const f of ['src/components/auth/RecoveryCodes.tsx','src/components/auth/AccountRecoveryPanel.tsx','src/components/auth/AccountSecurity.tsx','src/lib/business-auth-client.ts'])assert.doesNotMatch(read(f),/localStorage|sessionStorage|console\.|dangerouslySetInnerHTML/,f);
});

test('recovery replaces one lost factor, once, and only with the other factor',{skip:!live&&'disposable CI PostgreSQL required'},async()=>{
 const {dir,load}=build(),schema='rec_'+randomBytes(8).toString('hex'),root=new Pool({connectionString:url,max:1});let pool;
 try{
  const r=load('iam-recovery'),iam=load('business-iam'),c=load('business-iam-crypto');
  process.env.RTICORE_IAM_ENCRYPTION_KEY=randomBytes(32).toString('base64');
  await root.query('CREATE SCHEMA '+schema);pool=new Pool({connectionString:url,max:6,options:'-c search_path='+schema});
  await pool.query("CREATE TABLE rticore_members(email text PRIMARY KEY,active bigint NOT NULL,role text NOT NULL DEFAULT 'sales')");
  await pool.query(read('deployment/hostinger/migrations/0062_business_iam.sql'));
  const migration=read('deployment/hostinger/migrations/0094_business_iam_recovery.sql');await pool.query(migration);await pool.query(migration);
  const db={prepare(sql){let i=0;sql=sql.replace(/\?/g,()=>'$'+(++i));return {bind(...a){return {first:async()=>(await pool.query(sql,a)).rows[0]||null,run:async()=>pool.query(sql,a)};}};}};
  const one=async(sql,...a)=>(await pool.query(sql,a)).rows[0],audits=async a=>Number((await one('SELECT count(*) n FROM rticore_iam_audit WHERE action=$1',a)).n);
  const left=async e=>Number((await one('SELECT count(*) n FROM rticore_iam_recovery_codes WHERE email=$1',e)).n),sessions=async e=>Number((await one('SELECT count(*) n FROM rticore_iam_sessions WHERE email=$1',e)).n);
  const freeOtp=()=>pool.query('UPDATE rticore_iam_credentials SET last_totp_step=-1'),freeRate=()=>pool.query('DELETE FROM rticore_iam_rate');
  const email='owner@example.invalid',other='other@example.invalid',oldPassword='synthetic old password 1',newPassword='synthetic new password 2';
  let seed=randomBytes(20);const otp=(s=seed)=>c.totpCode(s,Math.floor(Date.now()/30000));
  await pool.query('INSERT INTO rticore_members(email,active) VALUES($1,1),($2,1)',[email,other]);

  // Activation issues the first codes exactly once; only keyed hashes reach the database.
  const invite=c.newToken();
  await pool.query("INSERT INTO rticore_iam_credentials(email,totp_cipher,invite_hash,invite_expires) VALUES($1,$2,$3,now()+interval '30 minutes')",[email,c.encryptSeed(seed,email),c.tokenHash(invite)]);
  assert.equal(await r.issueInitialRecoveryCodes(db,email),null,'no codes before activation');
  assert.equal(await iam.enrollBusiness(db,invite,oldPassword,otp()),email);
  const first=await r.issueInitialRecoveryCodes(db,email);
  assert.equal(first.length,8);assert.equal(new Set(first).size,8);for(const x of first)assert.match(x,/^([A-Z2-7]{4}-){3}[A-Z2-7]{4}$/);
  assert.equal(await r.issueInitialRecoveryCodes(db,email),null,'never reissued silently');assert.equal(await left(email),8);
  const stored=JSON.stringify((await pool.query('SELECT * FROM rticore_iam_recovery_codes')).rows);
  for(const x of first)assert.ok(!stored.includes(x)&&!stored.includes(x.replace(/-/g,'')));
  await pool.query('INSERT INTO rticore_iam_credentials(email,totp_cipher,password_hash,enrolled_at) VALUES($1,$2,$3,now())',[other,c.encryptSeed(randomBytes(20),other),await c.hashPassword(oldPassword)]);

  // Signed-in replacement needs a live session, the password and a fresh OTP.
  await freeOtp();const login=await iam.loginBusinessResult(db,email,oldPassword,otp());assert.equal(login.status,'verified');
  const as=t=>new Request('https://rticore.example/api/business-auth',{headers:{cookie:c.SESSION_COOKIE+'='+t}});
  assert.deepEqual((await r.recoveryStatus(db,as(login.token))).remaining,8);assert.equal(await r.recoveryStatus(db,as(c.newToken())),null);
  assert.equal((await r.replaceRecoveryCodes(db,as(login.token),oldPassword,otp())).status,'rejected','login OTP cannot be replayed');
  await freeOtp();
  assert.equal((await r.replaceRecoveryCodes(db,as(login.token),'wrong synthetic password',otp())).status,'rejected');
  assert.equal((await r.replaceRecoveryCodes(db,as(c.newToken()),oldPassword,otp())).status,'rejected');
  const issued=await r.replaceRecoveryCodes(db,as(login.token),oldPassword,otp());
  assert.equal(issued.status,'issued');assert.equal(await left(email),8);const codes=issued.codes;
  await freeOtp();assert.equal((await r.recoverPassword(db,email,first[0],otp(),newPassword)).status,'rejected','replaced codes are dead');

  // A code alone, a code of someone else, or a code with a wrong factor changes nothing.
  for(const attempt of [()=>r.recoverPassword(db,email,codes[0],'000000',newPassword),()=>r.recoverPassword(db,other,codes[0],otp(),newPassword),()=>r.recoverPassword(db,email,'AAAA-AAAA-AAAA-AAAA',otp(),newPassword),()=>r.recoverPassword(db,email,codes[0],otp(),'too short'),()=>r.startAuthenticatorRecovery(db,email,codes[0],'wrong synthetic password'),()=>r.startAuthenticatorRecovery(db,email,'AAAA-AAAA-AAAA-AAAA',oldPassword)])assert.equal((await attempt()).status,'rejected');
  assert.equal(await left(email),8);assert.equal(await sessions(email),1);

  // Forgotten password: one of two simultaneous uses wins; old password and sessions stop working.
  await freeRate();
  const race=await Promise.all([r.recoverPassword(db,email,codes[0],otp(),newPassword),r.recoverPassword(db,email,codes[0],otp(),newPassword+' b')]);
  assert.deepEqual(race.map(x=>x.status).sort(),['recovered','rejected']);const current=race[0].status==='recovered'?newPassword:newPassword+' b';
  assert.equal(await left(email),7);assert.equal(await sessions(email),0);assert.equal(await audits('password_recovered'),1);
  await freeOtp();await freeRate();
  assert.equal((await iam.loginBusinessResult(db,email,oldPassword,otp())).status,'rejected');
  assert.equal((await r.recoverPassword(db,email,codes[0],otp(),oldPassword)).status,'rejected','single use');
  assert.equal((await iam.loginBusinessResult(db,email,current,otp())).status,'verified');

  // Lost authenticator: nothing changes until the new device proves itself.
  const start=await r.startAuthenticatorRecovery(db,email,codes[1],current);assert.equal(start.status,'started');
  assert.equal(await left(email),7);assert.equal(await sessions(email),1);
  assert.equal((await r.finishAuthenticatorRecovery(db,start.ticket,'000000')).status,'rejected');
  const decode=s=>{let bits=0,v=0;const out=[];for(const ch of s){v=(v<<5)|'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch);bits+=5;if(bits>=8)out.push((v>>>(bits-=8))&255);}return Buffer.from(out);};
  const fresh=decode(start.seed),before=seed;
  assert.equal((await r.finishAuthenticatorRecovery(db,start.ticket,otp(before))).status,'rejected','old authenticator is not accepted');
  assert.equal((await r.finishAuthenticatorRecovery(db,start.ticket,otp(fresh))).status,'recovered');seed=fresh;
  assert.equal(await left(email),6);assert.equal(await sessions(email),0);assert.equal(await audits('mfa_recovered'),1);
  assert.equal((await r.finishAuthenticatorRecovery(db,start.ticket,otp(fresh))).status,'rejected','ticket cannot be replayed');
  await freeOtp();await freeRate();
  assert.equal((await iam.loginBusinessResult(db,email,current,otp(before))).status,'rejected');
  assert.equal((await iam.loginBusinessResult(db,email,current,otp(fresh))).status,'verified');

  // A ticket opened before another credential change is void.
  const stale=await r.startAuthenticatorRecovery(db,email,codes[2],current);await freeOtp();
  assert.equal((await r.recoverPassword(db,email,codes[3],otp(),oldPassword)).status,'recovered');
  assert.equal((await r.finishAuthenticatorRecovery(db,stale.ticket,otp(decode(stale.seed)))).status,'rejected');

  // Strangers cannot use up a person's recovery attempts; a thief of a code gets ten guesses a day.
  await freeRate();for(let i=0;i<40;i++)assert.equal((await r.recoverPassword(db,email,'AAAA-AAAA-AAAA-AA'+'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[i%32]+'A',otp(),newPassword)).status,'rejected');
  await freeOtp();const results=[];for(let i=0;i<11;i++)results.push((await r.recoverPassword(db,email,codes[4],'000000',newPassword)).status);
  assert.deepEqual(results,[...Array(10).fill('rejected'),'rate_limited']);

  // Deactivated members cannot recover; an administrator reset removes the codes as well.
  await freeRate();await pool.query('UPDATE rticore_members SET active=0 WHERE email=$1',[email]);
  assert.equal((await r.recoverPassword(db,email,codes[4],otp(),newPassword)).status,'rejected');
  await pool.query('DELETE FROM rticore_iam_credentials WHERE email=$1',[email]);assert.equal(await left(email),0);
 }finally{delete process.env.RTICORE_IAM_ENCRYPTION_KEY;await pool?.end();await root.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE').catch(()=>{});await root.end();fs.rmSync(dir,{recursive:true,force:true});}
});
