const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomBytes}=require('node:crypto'),{Pool}=require('pg'),{buildSync}=require('esbuild');
test('isolated PostgreSQL enrollment, concurrent TOTP replay, session revocation, idle expiry and rate limit',async()=>{
 assert.equal(process.env.CI,'true');const url=process.env.RTICORE_ATOMIC_TEST_URL;assert.equal(url,'postgresql://rticore_ci:rticore_ci_only@127.0.0.1:5432/rticore_atomic_ci');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'business-iam-ci-')),schema='iam_'+randomBytes(8).toString('hex');
 const root=new Pool({connectionString:url,max:1});let pool;
 try{
 buildSync({entryPoints:['src/lib/business-iam.ts','src/lib/business-iam-crypto.ts','src/lib/admin-business-iam.ts'],bundle:true,platform:'node',format:'cjs',outdir:dir,logLevel:'silent'});
 const iam=require(path.join(dir,'business-iam.js')),crypto=require(path.join(dir,'business-iam-crypto.js'));
 process.env.RTICORE_IAM_ENCRYPTION_KEY=randomBytes(32).toString('base64');
 await root.query('CREATE SCHEMA '+schema);pool=new Pool({connectionString:url,max:4,options:'-c search_path='+schema});
 await pool.query('CREATE TABLE rticore_members(email text PRIMARY KEY,active bigint NOT NULL,role text NOT NULL DEFAULT \'viewer\')');
 await pool.query(fs.readFileSync('deployment/hostinger/migrations/0062_business_iam.sql','utf8'));
 const db={prepare(sql){let i=0;sql=sql.replace(/\?/g,()=>'$'+(++i));const statement={bind(...args){return {async first(){return (await pool.query(sql,args)).rows[0]||null;},async run(){return {success:true,meta:{changes:(await pool.query(sql,args)).rowCount}};}};}};return statement;}};
 const email='qa@example.invalid',seed=randomBytes(20),invite=crypto.newToken(),password='synthetic long password 123';
 await pool.query('INSERT INTO rticore_members(email,active) VALUES($1,1)',[email]);
 await pool.query("INSERT INTO rticore_iam_credentials(email,totp_cipher,invite_hash,invite_expires) VALUES($1,$2,$3,now()+interval '10 minutes')",[email,crypto.encryptSeed(seed,email),crypto.tokenHash(invite)]);
 assert.equal(await iam.enrollmentDetails(db,crypto.newToken()),null);
 assert.equal((await iam.enrollmentDetails(db,invite)).seed,crypto.base32(seed));
 const step=Math.floor(Date.now()/30000);
 assert.equal(await iam.enroll(db,invite,password,crypto.totpCode(seed,step-1)),true);
 assert.equal(await iam.enrollmentDetails(db,invite),null);
 assert.equal(await iam.enroll(db,invite,password,crypto.totpCode(seed,step-1)),false);
 assert.equal(await iam.loginBusiness(db,email,'wrong password 123',crypto.totpCode(seed,step)),null);
 assert.equal(await iam.loginBusiness(db,email,password,crypto.totpCode(seed,step-1)),null);
 const attempts=await Promise.all([iam.loginBusiness(db,email,password,crypto.totpCode(seed,step)),iam.loginBusiness(db,email,password,crypto.totpCode(seed,step))]);
 assert.equal(attempts.filter(Boolean).length,1);
 const token=attempts.find(Boolean),req=new Request('https://qa.invalid/api/sales/identity',{headers:{cookie:crypto.SESSION_COOKIE+'='+token}});
 assert.equal(await iam.verifyBusinessSession(db,req),email);
 const session=(await pool.query('SELECT token_hash,email FROM rticore_iam_sessions')).rows;assert.deepEqual(session,[{token_hash:crypto.tokenHash(token),email}]);
 assert.equal(await iam.verifyBusinessSession(db,new Request('https://qa.invalid',{headers:{'x-rticore-oidc-token':'forged'}})),null);
 await pool.query('UPDATE rticore_members SET active=0 WHERE email=$1',[email]);assert.equal(await iam.verifyBusinessSession(db,req),null);
 await pool.query('UPDATE rticore_members SET active=1 WHERE email=$1',[email]);
 await pool.query("UPDATE rticore_iam_sessions SET last_seen=now()-interval '31 minutes'");assert.equal(await iam.verifyBusinessSession(db,req),null);
 await iam.logoutBusiness(db,req);assert.equal((await pool.query('SELECT count(*)::int n FROM rticore_iam_sessions')).rows[0].n,0);
 assert.deepEqual((await pool.query('SELECT action FROM rticore_iam_audit ORDER BY id')).rows.map(x=>x.action),['enrolled','login','logout']);
 // Exercise the exact operator SQL used by private interactive CLI, not a parallel imitation.
 const {revokeBusinessCredential,issueBusinessInvitation}=await import('../scripts/business-iam-operator.mjs');
 const staleTokens=[crypto.newToken(),crypto.newToken()];
 for(const t of staleTokens)await pool.query("INSERT INTO rticore_iam_sessions(token_hash,email,expires_at) VALUES($1,$2,now()+interval '8 hours')",[crypto.tokenHash(t),email]);
 const oldRequest=t=>new Request('https://qa.invalid/api/sales/identity',{headers:{cookie:crypto.SESSION_COOKIE+'='+t}});
 assert.equal(await iam.verifyBusinessSession(db,oldRequest(staleTokens[0])),email);
 // Absolute expiry must deny access independently of last_seen.
 await pool.query("UPDATE rticore_iam_sessions SET created_at=now()-interval '9 hours',expires_at=now()-interval '1 hour' WHERE token_hash=$1",[crypto.tokenHash(staleTokens[1])]);
 assert.equal(await iam.verifyBusinessSession(db,oldRequest(staleTokens[1])),null);
 assert.equal((await revokeBusinessCredential(pool,email)).rowCount,1);
 assert.equal((await revokeBusinessCredential(pool,email)).rowCount,0);
 assert.equal((await pool.query('SELECT count(*)::int n FROM rticore_iam_credentials')).rows[0].n,0);
 assert.equal((await pool.query('SELECT count(*)::int n FROM rticore_iam_sessions')).rows[0].n,0);
 for(const t of staleTokens)assert.equal(await iam.verifyBusinessSession(db,oldRequest(t)),null);
 const nextSeed=randomBytes(20),nextInvite=crypto.newToken(),replacement=crypto.newToken(),nextPassword='new synthetic password 456';
 assert.equal((await issueBusinessInvitation(pool,email,crypto.encryptSeed(nextSeed,email),crypto.tokenHash(nextInvite))).rowCount,1);
 assert.equal((await issueBusinessInvitation(pool,email,crypto.encryptSeed(nextSeed,email),crypto.tokenHash(replacement))).rowCount,1);
 assert.equal(await iam.enrollmentDetails(db,nextInvite),null);
 assert.equal((await iam.enrollmentDetails(db,replacement)).seed,crypto.base32(nextSeed));
 const newStep=Math.floor(Date.now()/30000);
 assert.equal(await iam.enroll(db,replacement,nextPassword,crypto.totpCode(nextSeed,newStep-1)),true);
 assert.equal((await issueBusinessInvitation(pool,email,crypto.encryptSeed(seed,email),crypto.tokenHash(invite))).rowCount,0);
 for(const t of staleTokens)assert.equal(await iam.verifyBusinessSession(db,oldRequest(t)),null);
 const newToken=await iam.loginBusiness(db,email,nextPassword,crypto.totpCode(nextSeed,newStep));
 assert.ok(newToken);
 assert.equal(await iam.verifyBusinessSession(db,oldRequest(newToken)),email);
 assert.deepEqual((await pool.query('SELECT action FROM rticore_iam_audit ORDER BY id')).rows.map(x=>x.action),['enrolled','login','logout','revoke','invite','invite','enrolled','login']);
 for(let i=0;i<5;i++)assert.equal(await iam.rateAllowed(db,'test','identity'),true);
 assert.equal(await iam.rateAllowed(db,'test','identity'),false);
 const bucket='test:'+crypto.tokenHash('identity').slice(0,3);
 await pool.query("UPDATE rticore_iam_rate SET window_id=floor(extract(epoch from statement_timestamp())/900)::bigint+1 WHERE bucket=$1",[bucket]);
 assert.equal(await iam.rateAllowed(db,'test','identity'),false);
 assert.equal((await pool.query('SELECT attempts FROM rticore_iam_rate WHERE bucket=$1',[bucket])).rows[0].attempts,5);
 await pool.query("UPDATE rticore_iam_rate SET window_id=floor(extract(epoch from statement_timestamp())/900)::bigint-1 WHERE bucket=$1",[bucket]);
 assert.equal(await iam.rateAllowed(db,'test','identity'),true);
 assert.equal((await pool.query('SELECT attempts FROM rticore_iam_rate WHERE bucket=$1',[bucket])).rows[0].attempts,1);

 // Admin lifecycle: exact production mutation SQL, actor session and audit.
 const admin=require(path.join(dir,'admin-business-iam.js'));
 await pool.query("CREATE TABLE rticore_audit_log(id text PRIMARY KEY,tenant_id text,action text,actor_email text,summary text)");
 await pool.query("UPDATE rticore_members SET role='admin' WHERE email=$1",[email]);
 const target='new@example.invalid';
 await pool.query("INSERT INTO rticore_members(email,active) VALUES($1,1)",[target]);
 const adminReq=oldRequest(newToken);
 assert.equal(await admin.adminIamMutation(db,adminReq,email,email,'invite'),null);
 assert.equal(await admin.adminIamMutation(db,oldRequest(crypto.newToken()),email,target,'invite'),null);
 const issued=await admin.adminIamMutation(db,adminReq,email,target,'invite');assert.ok(issued.token);
 const renewed=await admin.adminIamMutation(db,adminReq,email,target,'invite');assert.ok(renewed.token);
 assert.equal(await iam.enrollmentDetails(db,issued.token),null);
 assert.ok(await admin.adminIamMutation(db,adminReq,email,target,'cancel'));
 assert.equal(await iam.enrollmentDetails(db,renewed.token),null);
 assert.equal(await admin.adminIamStepUp(db,email,'incorrect password 123','000000'),false);
 // Freeze application time only; the production database still enforces the atomic replay check and rate limit.
 const originalNow=Date.now;
 try{
  Date.now=()=>newStep*30000+1000;
  assert.equal(await admin.adminIamStepUpResult(db,email,nextPassword,crypto.totpCode(nextSeed,newStep)),'stale_otp_or_credentials');
  Date.now=()=>(newStep+1)*30000+1000;
  const fresh=crypto.totpCode(nextSeed,newStep+1);
  const results=await Promise.all([admin.adminIamStepUpResult(db,email,nextPassword,fresh),admin.adminIamStepUpResult(db,email,nextPassword,fresh)]);
  assert.deepEqual(results.sort(),['stale_otp_or_credentials','verified']);
  const validCodes=new Set([newStep,newStep+1,newStep+2].map(s=>crypto.totpCode(nextSeed,s)));
  const invalid=['000000','000001','000002','000003'].find(s=>!validCodes.has(s));
  assert.equal(await admin.adminIamStepUpResult(db,email,nextPassword,invalid),'invalid_otp');
  assert.equal(await admin.adminIamStepUpResult(db,email,nextPassword,fresh),'rate_limited');
 }finally{Date.now=originalNow;}
 const audit=(await pool.query("SELECT actor_email,summary,action FROM rticore_audit_log ORDER BY action")).rows;
 assert.equal(audit.length,3);assert.ok(audit.every(x=>x.actor_email===email&&x.summary===target));
 }finally{delete process.env.RTICORE_IAM_ENCRYPTION_KEY;await pool?.end();await root.query('DROP SCHEMA IF EXISTS '+schema+' CASCADE');await root.end();fs.rmSync(dir,{recursive:true,force:true});}
});

test('business login and administrator step-up explain local TOTP generation, not email delivery',()=>{
 const login=fs.readFileSync('src/components/auth/BusinessLoginPanel.tsx','utf8');
 const admin=fs.readFileSync('src/components/admin/AdminIamPanel.tsx','utf8');
 assert.match(login,/tidak dikirim melalui email atau SMS/);
 assert.match(login,/setiap 30 detik/);
 assert.match(login,/tanggal dan waktu otomatis/);
 assert.match(admin,/bukan email atau SMS/);
 assert.match(admin,/tidak dapat digunakan ulang/);
 assert.match(login,/autoComplete="one-time-code"/);
 assert.match(admin,/autoComplete="one-time-code"/);
});

test('optional email invitation adapter is disabled by default and distinguishes acceptance from failure',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'iam-mail-ci-'));
 try{
  buildSync({entryPoints:['src/lib/iam-invite-mail.ts'],bundle:true,platform:'node',format:'cjs',outdir:dir,logLevel:'silent'});
  const {inviteMailConfig,deliverInvitation}=require(path.join(dir,'iam-invite-mail.js'));
  const env={RTICORE_IAM_INVITE_EMAIL_ENABLED:'true',RTICORE_IAM_MAIL_API_KEY:'re_synthetic_key_123',RTICORE_IAM_MAIL_FROM:'activation@example.invalid',RTICORE_PUBLIC_ORIGIN:'https://qa.invalid'};
  assert.equal(inviteMailConfig({}),null);
  assert.equal(inviteMailConfig({...env,RTICORE_IAM_INVITE_EMAIL_ENABLED:'false'}),null);
  assert.equal(inviteMailConfig({...env,RTICORE_PUBLIC_ORIGIN:'http://qa.invalid'}),null);
  const cfg=inviteMailConfig(env),token=randomBytes(32).toString('base64url');
  let calls=0;
  const send=async(url,options)=>{calls++;assert.equal(url,'https://api.resend.com/emails');assert.equal(options.redirect,'error');const body=JSON.parse(options.body);assert.deepEqual(body.to,['recipient@example.invalid']);assert.match(body.text,/autentikator/);assert.ok(body.text.includes(token));assert.ok(!body.text.includes(cfg.key));assert.ok(!options.headers['Idempotency-Key'].includes(token));return Response.json({id:'fake-provider-id'});};
  assert.equal(await deliverInvitation(cfg,'recipient@example.invalid',token,send),'accepted');
  assert.equal(await deliverInvitation(cfg,'recipient@example.invalid,other@example.invalid',token,send),'unconfirmed');
  assert.equal(await deliverInvitation(cfg,'recipient@example.invalid','invalid',send),'unconfirmed');
  assert.equal(calls,1);
  assert.equal(await deliverInvitation(cfg,'recipient@example.invalid',token,async()=>new Response('',{status:403})),'unconfirmed');
  assert.equal(await deliverInvitation(cfg,'recipient@example.invalid',token,async()=>{throw Error('synthetic network error');}),'unconfirmed');
  const route=fs.readFileSync('src/app/api/boq/iam/route.ts','utf8');
  assert.ok(route.indexOf('adminIamStepUpResult(i.db')<route.indexOf('mail.deliverInvitation'));
  assert.ok(route.indexOf('adminIamMutation(i.db')<route.indexOf('mail.deliverInvitation'));
  assert.match(route,/p\.recipient_confirmed!==true/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('password visibility controls preserve masked default, accessible toggle and IAM input contracts',()=>{
 const control=fs.readFileSync('src/components/auth/PasswordVisibilityInput.tsx','utf8');
 const login=fs.readFileSync('src/components/auth/BusinessLoginPanel.tsx','utf8');
 const admin=fs.readFileSync('src/components/admin/AdminIamPanel.tsx','utf8');
 assert.match(control,/useState\(false\)/);
 assert.match(control,/type=\{revealed\?'text':'password'\}/);
 assert.match(control,/const revealed=visible&&!disabled/);
 assert.match(control,/type="button"/);
 assert.match(control,/aria-pressed=\{revealed\}/);
 assert.match(control,/Sembunyikan password/);
 assert.match(control,/Tampilkan password/);
 assert.match(login,/<PasswordVisibilityInput key=\{mode\}/);
 assert.match(login,/autoComplete=\{mode==='enroll'\?'new-password':'current-password'\} required minLength=\{14\} maxLength=\{128\}/);
 assert.match(admin,/<PasswordVisibilityInput key=\{action\}/);
 assert.match(admin,/autoComplete="current-password"/);
});

test('mail readiness reports configuration only and never exposes credentials or sender',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'iam-mail-readiness-'));
 try{
  buildSync({entryPoints:['src/lib/iam-invite-mail.ts'],bundle:true,platform:'node',format:'cjs',outdir:dir,logLevel:'silent'});
  const {inviteMailReadiness}=require(path.join(dir,'iam-invite-mail.js'));
  const env={RTICORE_IAM_INVITE_EMAIL_ENABLED:'true',RTICORE_IAM_MAIL_API_KEY:'re_synthetic_key_123',RTICORE_IAM_MAIL_FROM:'activation@example.invalid',RTICORE_PUBLIC_ORIGIN:'https://qa.invalid'};
  const ready=inviteMailReadiness(env);
  assert.deepEqual(ready,{enabled:true,key_format_valid:true,sender_format_valid:true,origin_valid:true,configured:true,provider_verified:false,inbox_verified:false});
  assert.equal(inviteMailReadiness({}).configured,false);
  assert.equal(inviteMailReadiness({...env,RTICORE_IAM_MAIL_API_KEY:'wrong'}).configured,false);
  assert.equal(inviteMailReadiness({...env,RTICORE_IAM_INVITE_EMAIL_ENABLED:'false'}).configured,false);
  assert.equal(inviteMailReadiness({...env,RTICORE_PUBLIC_ORIGIN:'http://qa.invalid'}).origin_valid,false);
  for(const value of Object.values(env).slice(1))assert.ok(!JSON.stringify(ready).includes(value));
  const route=fs.readFileSync('src/app/api/boq/iam/route.ts','utf8');
  const get=route.slice(route.indexOf('export async function GET'),route.indexOf('export async function POST'));
  assert.ok(get.indexOf("a.identity.role!=='admin'||a.identity.rolePreview")<get.indexOf("get('diagnostics')"));
  assert.match(get,/mail:inviteMailReadiness\(\)/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
