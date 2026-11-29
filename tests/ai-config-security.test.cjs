const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const root=join(__dirname,'..');
const text=path=>readFileSync(join(root,path),'utf8');

test('all six providers are allowlisted and client cannot invent outbound endpoint',()=>{
 const registry=text('src/lib/ai-provider-registry.ts');
 for(const id of ['openai','gemini','anthropic','groq','openrouter','deepseek'])
  assert.match(registry,new RegExp("id:'"+id+"'"));
 assert.match(registry,/isProviderId/);
 assert.match(registry,/safeModel/);
 const vault=text('src/lib/ai-credential-vault.ts');
 assert.doesNotMatch(vault,/fetch\(.*userProvidedUrl/);
 for(const host of ['api.openai.com','generativelanguage.googleapis.com','api.anthropic.com','api.groq.com','openrouter.ai','api.deepseek.com'])
  assert.ok(vault.includes(host),host);
});
test('only server stores ciphertext; GET response cannot leak key, native signed OIDC and active membership protect requests',()=>{
 const route=text('src/app/api/ai/config/route.ts');
 const auth=text('src/lib/boq-auth.ts');
 const vault=text('src/lib/ai-credential-vault.ts');
 assert.match(route,/authorizeBoQ\(req\)/);
 assert.match(route,/auth\.identity\.role!=='admin'/);
 assert.match(auth,/verifyNativeOIDCToken\(token,/);
 assert.match(auth,/requireActiveNativeSession\(token,/);
 const oidc=text('src/lib/native-oidc.ts');
 assert.match(oidc,/jwtVerify/);
 assert.match(oidc,/payload\.acr!=='2'/);
 assert.doesNotMatch(auth,/cf-access-jwt-assertion/);
 assert.match(auth,/rticore_members/);
 assert.match(route,/listProviders/);
 assert.doesNotMatch(route,/config:\s*updated|configs:\s*appStore\.getAIConfigs/);
 assert.match(vault,/AES-GCM/);
 assert.match(vault,/crypto\.getRandomValues/);
 assert.match(vault,/RTICORE_AI_ENCRYPTION_KEY/);
 assert.match(vault,/additionalData:utf8\.encode/);
 assert.match(vault,/RTICORE-AI:/);
 const sql=text('migrations/0002_ai_connections.sql');
 assert.match(sql,/key_ciphertext TEXT/);
 assert.match(sql,/rticore_ai_config_audit/);
 assert.doesNotMatch(sql,/api_key_plaintext/);
});
test('AI generation is admin-gated and demo API stays blocked',()=>{
 const middleware=text('src/middleware.ts');
 assert.match(middleware, /'\/api\/ai\/config'/);
 assert.match(middleware, /'\/api\/ai\/generate'/);
 assert.match(middleware,/API demo nonpersisten dinonaktifkan/);
 const route=text('src/app/api/ai/generate/route.ts');
 assert.match(route,/auth\.identity\.role!=='admin'/);
 assert.match(route,/runPriorityChain/);
 assert.doesNotMatch(route,/appStore/);
 assert.doesNotMatch(route,/generateLocalExpertResponse/);
});
test('mobile link is reachable, browser does not show saved key values',()=>{
 const ui=text('src/app/settings/ai/page.tsx');
 const nav=text('src/components/layout/MobileNav.tsx');
 const sidebar=text('src/components/layout/Sidebar.tsx');
 const menu=text('src/lib/enterprise-navigation.ts');
 assert.match(ui,/type="password"/);
 assert.match(ui,/p\.hasKey/);
 assert.doesNotMatch(ui,/type={showKey/);
 assert.match(ui,/x-rticore-ai-admin/);
 assert.match(menu,/item\('API Key','\/settings\/ai',\['admin'\]\)/);
 assert.match(nav,/navigationForRole/);
 assert.match(sidebar,/navigationForRole/);
});

test('Admin sees encryption readiness without seeing secrets and gets actionable failures',()=>{
 const route=text('src/app/api/ai/config/route.ts');
 const ui=text('src/app/settings/ai/page.tsx');
 assert.match(route,/encryptionReady/);
 assert.match(route,/encryptionKey\(\)\.then\(\(\)=>true,\(\)=>false\)/);
 assert.match(route,/AI_ENCRYPTION_NOT_READY/);
 assert.match(route,/AI_CONFIG_WRITE_FAILED/);
 assert.match(ui,/encryptionReady===false/);
 assert.match(ui,/noticeScope===p\.id/);
 assert.match(ui,/autoCapitalize="off"/);
 assert.doesNotMatch(route,/RTICORE_AI_ENCRYPTION_KEY.*:\s*configured/);
});
test('AI action does not overlay Admin API key controls on mobile',()=>{
 const component=text('src/components/ai/AIWorkbench.tsx');
 const shell=text('src/components/layout/AppShell.tsx');
 const start=component.indexOf("{!contextOnly&&pathname!=='/settings/ai'");
 assert.ok(start>=0,'launcher must be guarded by contextOnly and settings route');
 const end=component.indexOf('</button>}',start);
 assert.ok(end>start,'launcher closing tag must exist');
 const trigger=component.slice(start,end);
 assert.match(component,/pathname!=='\/settings\/ai'/);
 // Mobile action belongs to document flow, before the form. Desktop can float.
 const classMatch=trigger.match(/className="([^"]+)"/);
 assert.ok(classMatch,'launcher must have explicit responsive classes');
 const classes=classMatch[1].split(/\s+/);
 assert.ok(classes.includes('inline-flex'));
 assert.ok(classes.includes('min-h-11'));
 assert.ok(classes.includes('lg:fixed'));
 assert.ok(!classes.includes('fixed')&&!classes.includes('absolute'));
 assert.ok(!classes.some(c=>/^(?:sm:|md:)?(?:fixed|absolute)$/.test(c)));
 // Global drafting launcher was intentionally removed; retain explicit navbar assistant.
 assert.match(shell,/\{role&&<AIWorkbench contextOnly\/>\}/);
 assert.doesNotMatch(shell,/<AIWorkbench\s*\/>/);
 assert.match(component,/if\(contextOnly&&!open\)return null/);
 assert.match(component,/\{!contextOnly&&pathname/);
 assert.match(component,/addEventListener\('rticore-ai-context',receive\)/);
 assert.match(component,/if\(!approved\|\|!providers.length\|\|busy\)return/);
 assert.match(shell,/<main[^>]*>\s*{children}/);
 const navbar=text('src/components/layout/Navbar.tsx');
 assert.match(navbar,/title="Buka AI Business Assistant"/);
 assert.match(navbar,/aiAssistantOpen && typeof document !== 'undefined' && createPortal/);
 assert.match(navbar,/aria-modal="true"/);
 assert.match(navbar,/fetch\('\/api\/ai\/generate'/);
 assert.match(shell,/lg:h-dvh lg:overflow-hidden/);
 assert.match(shell,/print:overflow-visible/);
 assert.match(component,/aria-label="Buka opsi AI untuk drafting dan analisis"/);
});
