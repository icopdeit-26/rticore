import {authorizeBoQ,privateHeaders} from '@/lib/boq-auth';
import {readSessionCookie} from '@/lib/business-iam-crypto';
import {executeNativeEntityBatch} from '@/lib/postgres-db';
import {readScopedResourceAllocations} from '@/lib/scoped-resource-allocations';
import {TENANT,safeID} from '@/lib/sales-workflow';

export const dynamic='force-dynamic';
const fail=(message:string,status:number)=>Response.json({success:false,message},{status,headers:privateHeaders});

// Staged, read-only pilot; not enabled by default and not a production release gate.
export async function GET(req:Request){
 if(process.env.RTICORE_RUNTIME!=='hostinger'||process.env.RTICORE_AUTH_MODE!=='business'||process.env.RTICORE_ENABLE_SCOPED_RESOURCE_READ!=='1')return fail('Scoped resource pilot tidak tersedia',404);
 const a=await authorizeBoQ(req);
 if(!a.ok)return a.response;
 if(a.identity.role!=='admin'||a.identity.assignedRole!=='admin'||a.identity.rolePreview)return fail('Akses tidak diizinkan',403);
 const sessionToken=readSessionCookie(req.headers.get('cookie'));
 if(!sessionToken)return fail('Login dan MFA diperlukan',401);
 const query=new URL(req.url).searchParams;
 const entity=query.get('legal_entity_id'),opportunity=query.get('opportunity_id');
 if(query.getAll('legal_entity_id').length!==1||query.getAll('opportunity_id').length!==1||[...query.keys()].some(k=>k!=='legal_entity_id'&&k!=='opportunity_id')||!safeID(entity)||!safeID(opportunity))return fail('Scope tidak valid',422);
 try{
  const items=await readScopedResourceAllocations(executeNativeEntityBatch,{sessionToken,tenant:TENANT,entity,opportunity,email:a.identity.email});
  return Response.json({success:true,items},{headers:privateHeaders});
 }catch(e){
  if(e instanceof Error&&e.message==='ENTITY_SCOPE_DENIED')return fail('Akses legal entity tidak diizinkan',403);
  return fail('Scoped resource pilot belum tersedia',503);
 }
}
