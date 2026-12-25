// Regression for the real Next middleware route allowlist, not a fake HTTP UAT.
// This gate does NOT establish authenticated Access acceptance or D1 readiness.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const base = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(base, 'src/middleware.ts'), 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText;
const sandboxModule = { exports: {} };
const runtimeEnv={};
const nextServer = {
  NextResponse: {
    next: (init) => ({ status: 200, allowed: true, requestHeaders: init?.request?.headers, headers: new Headers() }),
    redirect: (url,status)=>({status,location:url.pathname,headers:new Map()}),
    json: (body, options) => ({ status: options.status, body, headers: options.headers })
  }
};
vm.runInNewContext(js, {
  exports: sandboxModule.exports,
  process:{env:runtimeEnv},URL,Headers,crypto:globalThis.crypto,btoa,
  require: name => {
    assert.equal(name, 'next/server');
    return nextServer;
  }
}, { filename: 'src/middleware.ts' });
const { middleware, isEnabledD1ApiRoute } = sandboxModule.exports;

const permitted = [
  '/api/health/live', '/api/health/ready',
  '/api/boq', '/api/boq/catalog', '/api/ai/config', '/api/ai/generate',
  '/api/ai/assist', '/api/scoping/upload', '/api/reference/postal',
  '/api/marketing/leads', '/api/marketing/campaigns',
  '/api/marketing/lead-intelligence', '/api/sales',
  '/api/sales/customer360', '/api/sales/service-operations',
  '/api/partners', '/api/reports', '/api/admin/system', '/api/psa/timesheets', '/api/platform/diagnostics',
];
const blocked = [
  '/api/health', '/api/health/ready/debug', '/api/health/live-extra',
  '/api/opportunities', '/api/proposals', '/api/tenders', '/api/approvals',
  '/api/partners/export', '/api/reports/arbitrary', '/api/admin/system/debug',
  '/api/partners-malicious', '/api/report', '/api/admin',
  '/api/unknown', '/api/boq-impersonation', '/api/ai/unsafe', '/api/psa/timesheets/export',
];

test('existing D1 routes plus authenticated 0026 enterprise handlers are reachable', () => {
  for (const path of permitted) {
    assert.equal(isEnabledD1ApiRoute(path), true, path);
    assert.equal(middleware({ nextUrl: { pathname: path }, headers: new Headers() }).status, 200, path);
  }
});

test('legacy/unreviewed APIs and misleading prefix paths remain fail-closed', () => {
  for (const path of blocked) {
    assert.equal(isEnabledD1ApiRoute(path), false, path);
    const result = middleware({ nextUrl: { pathname: path }, headers: new Headers() });
    assert.equal(result.status, 503, path);
    assert.equal(result.headers['Cache-Control'], 'no-store');
  }
});

test('each newly enabled route still calls real server-side Access authorization', () => {
  for (const route of ['partners', 'reports', 'admin/system', 'psa/timesheets', 'platform/diagnostics']) {
    const code = fs.readFileSync(path.join(base, 'src/app/api', route, 'route.ts'), 'utf8');
    assert.match(code, /import\s*\{[^}]*authorizeBoQ[^}]*\}\s*from\s*['"]@\/lib\/boq-auth['"]/);
    assert.match(code, /await\s+authorizeBoQ\(req\)/);
    assert.match(code, /if\s*\(!a\.ok\)\s*return\s+a\.response/);
  }
});

test('native root redirects missing, malformed and duplicate cookie before streaming, never treats shape as authentication',()=>{
 Object.assign(runtimeEnv,{RTICORE_RUNTIME:'hostinger',RTICORE_AUTH_MODE:'business'});
 const req=cookie=>({nextUrl:{pathname:'/'},url:'https://rticore.example/',headers:new Headers(cookie?{cookie}:{})});
 try{
  for(const cookie of [null,'__Host-rticore_session=forged','__Host-rticore_session='+'a'.repeat(43)+'; __Host-rticore_session='+'b'.repeat(43)]){
   const result=middleware(req(cookie));assert.equal(result.status,307);assert.equal(result.location,'/login');assert.equal(result.headers.get('Cache-Control'),'no-store');
  }
  assert.equal(middleware(req('__Host-rticore_session='+'a'.repeat(43))).status,200,'server must still authorize token');
  runtimeEnv.RTICORE_AUTH_MODE='oidc';assert.equal(middleware(req(null)).status,200);
 }finally{delete runtimeEnv.RTICORE_RUNTIME;delete runtimeEnv.RTICORE_AUTH_MODE;}
});

test('feature governance route is exact, native-only and independently authenticated',()=>{
 const path='/api/admin/feature-flags';
 assert.equal(isEnabledD1ApiRoute(path),false);
 runtimeEnv.RTICORE_RUNTIME='hostinger';
 try{
  assert.equal(isEnabledD1ApiRoute(path),true);
  assert.equal(middleware({nextUrl:{pathname:path},headers:new Headers()}).status,200);
  for(const p of [path+'/',path+'/debug',path+'-extra','/api/admin/unknown']){
   assert.equal(isEnabledD1ApiRoute(p),false,p);
   assert.equal(middleware({nextUrl:{pathname:p},headers:new Headers()}).status,503,p);
  }
 }finally{delete runtimeEnv.RTICORE_RUNTIME;}
 const api=fs.readFileSync(base+'/src/app/api/admin/feature-flags/route.ts','utf8');
 assert.match(api,/await authorizeBoQ\(req\)/);
 assert.match(api,/await scope\(a.identity,entity\)/);
 assert.match(api,/role==='admin'/);
 assert.match(api,/role==='approver'/);
 assert.match(api,/lower\(requested_by\)<>\?/);
 assert.match(api,/activation:false/);
});

test('documents get a fresh nonce policy that a client header cannot choose; APIs keep the static baseline',()=>{
 const {pageContentSecurityPolicy,config}=sandboxModule.exports;
 const request=(pathname,headers={})=>({nextUrl:{pathname},url:'https://rticore.example'+pathname,headers:new Headers(headers)});
 const first=middleware(request('/sales/pipeline',{'content-security-policy':"script-src 'nonce-attacker'",'content-security-policy-report-only':"script-src 'nonce-attacker'"}));
 const second=middleware(request('/login'));
 const policy=first.headers.get('content-security-policy'),nonce=/'nonce-([A-Za-z0-9+/]{24})'/.exec(policy)[1];
 assert.equal(first.requestHeaders.get('content-security-policy'),policy,'Next.js must read the same nonce');
 assert.equal(first.requestHeaders.get('content-security-policy-report-only'),null);
 assert.ok(!policy.includes('attacker'));assert.ok(!second.headers.get('content-security-policy').includes(nonce));
 const script=/script-src ([^;]+)/.exec(policy)[1];
 assert.ok(!/unsafe-inline|unsafe-eval|https?:|\*/.test(script));
 for(const d of ["default-src 'self'","script-src-attr 'none'","connect-src 'self'","form-action 'self'","frame-ancestors 'none'","object-src 'none'","base-uri 'self'"])assert.ok(policy.includes(d),d);
 assert.ok(!policy.includes('upgrade-insecure-requests'));
 assert.ok(pageContentSecurityPolicy('n',{RTICORE_RUNTIME:'hostinger'}).includes('upgrade-insecure-requests'));
 assert.equal(middleware(request('/api/boq')).headers.get('content-security-policy'),null);
 assert.equal(middleware(request('/apiary')).headers.get('content-security-policy')!==null,true);
 runtimeEnv.RTICORE_CSP_MODE='report-only';
 try{const r=middleware(request('/login'));assert.equal(r.headers.get('content-security-policy'),null);assert.match(r.headers.get('content-security-policy-report-only'),/nonce-/);}
 finally{delete runtimeEnv.RTICORE_CSP_MODE;}
 const page=config.matcher.find(m=>typeof m==='object');assert.ok(page.missing.some(m=>m.key==='next-router-prefetch'));
});

test('public hosting previews are refused before any page, login or API handler runs', () => {
  const visit=(path,headers)=>middleware({url:'https://0.0.0.0:3000'+path,nextUrl:{pathname:path},headers:new Headers(headers)});
  const previews=[
    {host:'knowing-purple-nightingale-94.hostingersite.com'},
    {host:'PREVIEW.HostingerSite.com:443'},
    {host:'preview.hostingersite.com.'},
    {host:'127.0.0.1:3000','x-forwarded-host':'preview.hostingersite.com'},
    {host:'127.0.0.1:3000','x-forwarded-host':'edge.internal, preview.hostingersite.com'},
  ];
  for(const headers of previews)for(const path of ['/','/login','/sales/pipeline','/portal/flexguard','/api/health/ready','/api/business-auth','/api/boq','/api/tenders']){
    const r=visit(path,headers);
    assert.equal(r.status,503,JSON.stringify(headers)+path);
    assert.match(r.body.message,/pratinjau/);
    assert.equal(r.headers['Cache-Control'],'no-store');
  }
  // Prefetch requests skip the document matcher, so previews need a host matcher of their own.
  const hostMatcher=sandboxModule.exports.config.matcher.find(m=>m.has?.some(h=>h.type==='host'));
  assert.equal(hostMatcher.source,'/:path*');assert.equal(hostMatcher.missing,undefined);
  const pattern=new RegExp('^'+hostMatcher.has[0].value+'$');
  assert.ok(pattern.test('knowing-purple-nightingale-94.hostingersite.com'));
  for(const host of ['rticore.store','www.rticore.store','localhost','hostingersite.com.example.id'])assert.ok(!pattern.test(host),host);
  // The live site, local development and look-alike names keep working.
  runtimeEnv.RTICORE_PUBLIC_ORIGIN='https://rticore.store';
  try{
    for(const headers of previews)assert.equal(visit('/login',headers).status,503,JSON.stringify(headers));
    // Whatever a proxy puts in Host, a request for the official site is never mistaken for a preview.
    for(const headers of [{host:'alias.hostingersite.com','x-forwarded-host':'rticore.store'},{host:'rticore.store:443','x-forwarded-host':'alias.hostingersite.com'}])assert.equal(visit('/login',headers).status,200,JSON.stringify(headers));
    for(const host of ['rticore.store.hostingersite.com','xrticore.store.hostingersite.com'])assert.equal(visit('/login',{host}).status,503,host);
  }finally{delete runtimeEnv.RTICORE_PUBLIC_ORIGIN;}
  for(const headers of [{host:'rticore.store'},{host:'www.rticore.store'},{host:'127.0.0.1:3000','x-forwarded-host':'rticore.store'},{host:'localhost:3000'},{host:'hostingersite.com.example.id'},{host:'nothostingersite.com'},{}]){
    assert.equal(visit('/login',headers).status,200,JSON.stringify(headers));
    assert.equal(visit('/api/health/ready',headers).status,200,JSON.stringify(headers));
  }
});
