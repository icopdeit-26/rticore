/** Same-origin call to the native identity route, with a bounded wait and safe error text. */
export async function callBusinessAuth(payload:Record<string,unknown>):Promise<Record<string,unknown>>{
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),20000);
 try{
  const res=await fetch('/api/business-auth',{method:'POST',credentials:'same-origin',cache:'no-store',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  if(!(res.headers.get('content-type')||'').includes('application/json'))throw Error('Respons layanan identitas tidak tersedia. Silakan coba lagi.');
  const body=await res.json() as Record<string,unknown>;
  if(!res.ok||body.success!==true)throw Error(typeof body.message==='string'?body.message:'Permintaan tidak berhasil.');
  return body;
 }catch(e){
  if(controller.signal.aborted)throw Error('Waktu tunggu layanan habis. Coba lagi dengan kode autentikator yang baru.');
  throw e instanceof Error?e:Error('Layanan belum tersedia.');
 }finally{clearTimeout(timeout);}
}
