import {authorizeBoQ,privateHeaders} from '@/lib/boq-auth';
import {postalRegex,findPostalAreasByCode,validPostalSearchQuery,searchPostalSuggestions,getPostalReferenceScope,diagnosePostalReference,postalErrorCode} from '@/lib/indonesia-postal';
export const dynamic='force-dynamic';
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:privateHeaders});
export async function GET(request:Request){
 const auth=await authorizeBoQ(request);
 if(!auth.ok)return auth.response;
 if(!['admin','marketing','sales','presales','finance','approver','legal'].includes(auth.identity.role))
  return reply({success:false,message:'Tidak memiliki izin membaca referensi wilayah.'},403);
 const params=new URL(request.url).searchParams;
 if(params.get('diagnostics')==='1'){
  if(auth.identity.assignedRole!=='admin'||auth.identity.role!=='admin'||auth.identity.rolePreview)return reply({success:false,message:'Diagnostik hanya untuk administrator aktif.'},403);
  let databaseHost:string|null=null;
  if(process.env.RTICORE_RUNTIME==='hostinger'){
   try{databaseHost=new URL(process.env.DATABASE_URL||'').hostname;}catch{/* do not return raw connection string */}
  }
  const checks=await diagnosePostalReference(auth.identity.db);
  return reply({success:true,runtime:process.env.RTICORE_RUNTIME==='hostinger'?'hostinger':'local',databaseHost,checks});
 }
 if(params.has('q')){
  const q=params.get('q')||'';
  if(!validPostalSearchQuery(q))return reply({success:false,message:'Pencarian minimal 2 angka atau 3 huruf wilayah, maksimal 50 karakter.'},422);
  try{const scope=await getPostalReferenceScope(auth.identity.db);return reply({success:true,scope,suggestions:await searchPostalSuggestions(auth.identity.db,q)});}
  catch(error){const code=postalErrorCode(error);console.error('[postal] suggestion failed',code);return reply({success:false,code,message:'Referensi kode pos tidak dapat dibaca. Hubungi Administrator ('+code+').'},503);}
 }
 const postal=params.get('postal')||'';
 if(!postalRegex.test(postal))return reply({success:false,message:'Kode pos harus terdiri dari 5 angka.'},422);
 try{
  const scope=await getPostalReferenceScope(auth.identity.db);
  const areas=await findPostalAreasByCode(auth.identity.db,postal);
  if(areas.length>500)return reply({success:false,message:'Terlalu banyak wilayah pada kode pos ini; hubungi Administrator master data.'},409);
  if(areas.length===0)return reply({success:true,scope,areas:[],message:scope==='regional'?'Kode pos belum tersedia dalam cakupan 32 provinsi di luar Papua. Hubungi administrator untuk verifikasi alamat.':'Kode pos tidak ditemukan dalam referensi wilayah. Periksa kembali nomor yang dimasukkan.'});
  return reply({success:true,scope,areas});
 }catch(error){
  const code=postalErrorCode(error);console.error('[postal] lookup failed',code);
  return reply({success:false,code,message:'Referensi kode pos tidak dapat dibaca. Hubungi Administrator ('+code+').'},503);
 }
}
