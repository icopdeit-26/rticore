import {NextResponse} from 'next/server';
/**
 * The in-memory demo APIs had no authentication and relied on the middleware gate alone.
 * They now refuse on their own as well, so a routing or middleware fault cannot expose them.
 */
const retired=()=>NextResponse.json(
 {success:false,message:'API demo nonpersisten dinonaktifkan hingga migrasi otorisasi selesai.'},
 {status:503,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export const GET=retired,POST=retired,PATCH=retired;
