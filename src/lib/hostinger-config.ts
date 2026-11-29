/** Hostinger native runtime configuration. No secret values are included in errors. */
export function validateHostingerConfig(e: Record<string, string | undefined>): URL {
  if (e.RTICORE_RUNTIME !== 'hostinger' || e.RTICORE_LOCAL_MODE !== '0' ||
      (e.RTICORE_DB_ENGINE && e.RTICORE_DB_ENGINE !== 'postgres') ||
      e.NODE_TLS_REJECT_UNAUTHORIZED === '0')
    throw new Error('Hostinger requires native runtime, external PostgreSQL and disabled local login');
  if(e.RTICORE_AUTH_MODE && !['oidc','business'].includes(e.RTICORE_AUTH_MODE))throw Error('Unknown native authentication mode');
  if (e.RTICORE_AUTH_MODE!=='business' && e.HOSTNAME_BIND && !['127.0.0.1','::1'].includes(e.HOSTNAME_BIND)) throw new Error('Hostinger requires loopback origin');
  if(e.RTICORE_AUTH_MODE==='business'){
    if(!e.RTICORE_IAM_ENCRYPTION_KEY||!/^[A-Za-z0-9+/]{43}=$/.test(e.RTICORE_IAM_ENCRYPTION_KEY)||Buffer.from(e.RTICORE_IAM_ENCRYPTION_KEY,'base64').toString('base64')!==e.RTICORE_IAM_ENCRYPTION_KEY)throw Error('Business IAM requires dedicated 32-byte encryption key');
    if(e.HOSTNAME_BIND&&!['127.0.0.1','0.0.0.0','::1','::'].includes(e.HOSTNAME_BIND))throw Error('Invalid managed bind');
  }else{
    validateNativeOIDC(e);
    if (!e.RTICORE_OIDC_CLIENT_SECRET || e.RTICORE_OIDC_CLIENT_SECRET.length < 32) throw new Error('Hostinger requires confidential OIDC client secret');
  }
  let origin: URL;
  try { origin = new URL(e.RTICORE_PUBLIC_ORIGIN || ''); } catch { throw new Error('Hostinger requires public HTTPS origin'); }
  if(origin.protocol!=='https:' || origin.origin!==e.RTICORE_PUBLIC_ORIGIN || origin.username || origin.password) throw new Error('Hostinger requires canonical HTTPS origin');
  if (!e.DATABASE_URL) throw new Error('Hostinger requires DATABASE_URL');
  let url: URL;
  try { url = new URL(e.DATABASE_URL); } catch { throw new Error('Invalid PostgreSQL URL'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username ||
      !url.password || url.pathname.length < 2 || url.hash ||
      url.searchParams.getAll('sslmode').length !== 1 || url.searchParams.get('sslmode') !== 'verify-full' ||
      Array.from(url.searchParams.keys()).some(k => k !== 'sslmode'))
    throw new Error('Hostinger requires PostgreSQL URL with explicit sslmode=verify-full');
  // Do not let connection-string SSL options override the explicit verified TLS policy.
  url.search = '';
  return url;
}

/** Keycloak realm issuer and client/audience are operator-controlled, never request-derived. */
export function validateNativeOIDC(e: Record<string, string | undefined>) {
  let issuer: URL;
  try { issuer = new URL(e.RTICORE_OIDC_ISSUER || ''); }
  catch { throw new Error('Hostinger requires an HTTPS OIDC realm issuer'); }
  if (issuer.protocol !== 'https:' || issuer.username || issuer.password || issuer.search || issuer.hash ||
      !/^\/realms\/[A-Za-z0-9_-]+$/.test(issuer.pathname) ||
      (issuer.hostname==='cloudflareaccess.com'||issuer.hostname.endsWith('.cloudflareaccess.com')))
    throw new Error('Hostinger requires an independent HTTPS Keycloak realm issuer');
  const clientId = e.RTICORE_OIDC_CLIENT_ID || '';
  const audience = e.RTICORE_OIDC_AUDIENCE || '';
  if (!/^[A-Za-z0-9_.-]{1,128}$/.test(clientId) || !/^[A-Za-z0-9_.-]{1,128}$/.test(audience))
    throw new Error('Hostinger requires OIDC client ID and API audience');
  return { issuer: issuer.href, clientId, audience };
}
