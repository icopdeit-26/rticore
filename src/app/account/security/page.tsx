import type {Metadata} from 'next';
import {headers} from 'next/headers';
import {notFound,redirect} from 'next/navigation';
import {AccountSecurity} from '@/components/auth/AccountSecurity';
import {authorizeBoQ} from '@/lib/boq-auth';
import {readSessionCookie} from '@/lib/business-iam-crypto';
import {recoveryEnabled} from '@/lib/iam-recovery';
export const dynamic='force-dynamic';
export const runtime='nodejs';
export const metadata:Metadata={title:'Keamanan akun | RTICORE'};

// Personal page for every signed-in role. The server checks the session; the browser proves nothing.
export default async function AccountSecurityPage(){
 if(process.env.RTICORE_RUNTIME!=='hostinger'||process.env.RTICORE_AUTH_MODE!=='business')notFound();
 const cookie=(await headers()).get('cookie')||'',origin=process.env.RTICORE_PUBLIC_ORIGIN;
 if(!origin||!readSessionCookie(cookie))redirect('/login');
 const auth=await authorizeBoQ(new Request(new URL('/api/sales/identity',origin),{headers:{cookie}}));
 if(!auth.ok)redirect('/login');
 return <AccountSecurity email={auth.identity.email} enabled={recoveryEnabled()}/>;
}
