import { NextResponse, type NextRequest } from 'next/server';

// This is a route availability gate, NOT an authorization bypass.
// Every permitted D1 handler independently validates native IAM session or signed OIDC,
// membership, role, object ownership and transaction permissions server-side.
// Legacy demo APIs remain disabled until explicitly migrated and reviewed.
const D1_ROUTES = new Set([
  '/api/boq',
  '/api/ai/config',
  '/api/ai/generate',
  '/api/ai/assist',
  '/api/scoping/upload',
  '/api/reference/postal',
  '/api/marketing/leads',
  '/api/marketing/campaigns',
  '/api/marketing/lead-intelligence',
  '/api/sales',
  // Enterprise modules introduced with canonical migration 0026.
  // Previously unreachable due to an outdated middleware allowlist.
  '/api/partners',
  '/api/reports',
  '/api/admin/system',
  '/api/admin/options',
  '/api/admin/scoping-model',
  '/api/scoping/model',
  '/api/reference/options',
  '/api/psa/timesheets',
  // Read-only platform diagnostics for Admin and IT Developer Team (migration 0051).
  '/api/platform/diagnostics',
  // Local-mode login; refuses every write unless RTICORE_LOCAL_MODE=1 on localhost.
  '/api/local-auth',
  '/api/business-auth',
  // Public minimal probes; no business data or mutation access.
  '/api/health/live',
  '/api/health/ready',
  // RTI Finance Enterprise Suite API (migration 0052).
  '/api/finance',
]);

export function isEnabledD1ApiRoute(path: string): boolean {
  // Native governance requests only; authorization and maker-checker remain in the handler.
  if(path==='/api/admin/feature-flags')return process.env.RTICORE_RUNTIME==='hostinger';
  if(path==='/api/portal/flexguard'||path==='/api/portal/flexguard/auth')return process.env.RTICORE_RUNTIME==='hostinger'&&process.env.RTICORE_AUTH_MODE==='business'&&process.env.RTICORE_FLEXGUARD_ENTERPRISE_ENABLED==='1'&&process.env.RTICORE_FLEXGUARD_PORTAL_ENABLED==='1';
  return D1_ROUTES.has(path) || path.startsWith('/api/finance/') || path.startsWith('/api/erp/') || path.startsWith('/api/boq/') || path.startsWith('/api/sales/');
}

/**
 * Per-request script policy for HTML documents. Next.js reads the nonce from the request header and
 * applies it to its own scripts; every page renders dynamically, so no cached nonce can be reused.
 * Inline style attributes come from React markup, hence 'unsafe-inline' for styles only.
 * RTICORE_CSP_MODE=report-only is the operator rollback switch; the static baseline in
 * next.config.mjs (frame-ancestors, object-src, base-uri) stays enforced in either mode.
 */
export function pageContentSecurityPolicy(nonce: string, env: Record<string, string | undefined> = process.env): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
    "script-src-attr 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(env.RTICORE_RUNTIME === 'hostinger' ? ['upgrade-insecure-requests'] : []),
  ].join('; ');
}

function nextPage(request: NextRequest) {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const policy = pageContentSecurityPolicy(btoa(String.fromCharCode(...bytes)));
  const header = process.env.RTICORE_CSP_MODE === 'report-only' ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy';
  const headers = new Headers(request.headers);
  // Never let a client choose the nonce that Next.js will stamp on scripts.
  headers.delete('content-security-policy');
  headers.delete('content-security-policy-report-only');
  headers.set(header, policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set(header, policy);
  return response;
}

/**
 * RTICORE is served only from its official origin. Hosting previews of open pull requests
 * (*.hostingersite.com) exist to show that a build succeeds, not as a second entrance, so they are
 * refused before any page or API runs. Defence in depth: keep previews turned off in hPanel as well,
 * because a pull request can change this file. A request that also names the official host is always
 * served, so an unusual proxy setup can never take the live site down.
 */
export function isHostingPreviewRequest(headers: Headers, env: Record<string, string | undefined> = process.env): boolean {
  const hosts = ['host', 'x-forwarded-host']
    .flatMap(name => (headers.get(name) || '').split(','))
    .map(value => value.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, ''));
  const official = /^https:\/\/([^/:]+)/.exec(env.RTICORE_PUBLIC_ORIGIN || '')?.[1];
  if (official && hosts.includes(official)) return false;
  return hosts.some(host => /(?:^|\.)hostingersite\.com$/.test(host));
}

export function middleware(request: NextRequest) {
  if (isHostingPreviewRequest(request.headers)) {
    return NextResponse.json(
      { success: false, message: 'Situs pratinjau dinonaktifkan. Gunakan alamat resmi RTICORE.' },
      { status: 503, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' } },
    );
  }
  // Redirect anonymous native root before React streaming can turn redirect into a 200 HTML response.
  // Cookie shape is only a routing hint; the server root still verifies the actual database session.
  if (request.nextUrl.pathname === '/') {
    if (process.env.RTICORE_RUNTIME === 'hostinger' && process.env.RTICORE_AUTH_MODE === 'business') {
      const cookies=(request.headers.get('cookie')||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith('__Host-rticore_session='));
      if(cookies.length!==1||!/^__Host-rticore_session=[A-Za-z0-9_-]{43}$/.test(cookies[0])){
        const response=NextResponse.redirect(new URL('/login',request.url),307);
        response.headers.set('Cache-Control','no-store');
        return response;
      }
    }
    return nextPage(request);
  }
  if (!/^\/api(?:\/|$)/.test(request.nextUrl.pathname)) return nextPage(request);
  if (isEnabledD1ApiRoute(request.nextUrl.pathname)) return NextResponse.next();
  return NextResponse.json(
    { success: false, message: 'API demo nonpersisten dinonaktifkan hingga migrasi otorisasi selesai.' },
    { status: 503, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } },
  );
}

export const config = {
  matcher: [
    '/',
    '/api/:path*',
    // HTML documents only: build assets, public images and router prefetches need no nonce.
    {
      source: '/((?!api(?:/|$)|_next/static|_next/image|icon\\.png|logo-rti-[a-z]+\\.(?:png|jpeg)).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
    // Hosting previews: every path, including the prefetches and assets excluded above.
    { source: '/:path*', has: [{ type: 'host', value: '(?:.*\\.)?hostingersite\\.com' }] },
  ],
};
