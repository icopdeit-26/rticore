import {getRuntimeEnv} from '@/lib/runtime-env';
import {readBoundedJSON,RequestBodyError} from '@/lib/bounded-json';
import {serviceRequestContextAllowed,validToken} from '@/lib/cams-journal-contract';
import {operationEvent} from '@/lib/operations';
import {atomicSales} from '@/lib/sales-transactions';
import {TENANT} from '@/lib/sales-workflow';
import {trainerRecord,TrainerContractError} from '@/lib/trainer-contract';
import type {D1DB} from '@/lib/boq-auth';
export const runtime='nodejs';
export const dynamic='force-dynamic';
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});

/** Receives trainer master data from rtiinstitute.id. Stays off until RTI_TRAINER_SYNC_TOKEN is set. */
export async function POST(req:Request){
 try{
  const secret=process.env.RTI_TRAINER_SYNC_TOKEN;
  if(!secret)throw new TrainerContractError('TRAINER_SYNC_DISABLED',503);
  if(!serviceRequestContextAllowed(req.headers))throw new TrainerContractError('SERVICE_CONTEXT_REQUIRED',403);
  if(!validToken(req.headers.get('authorization'),secret))throw new TrainerContractError('UNAUTHORIZED',401);
  const t=trainerRecord(await readBoundedJSON(req,8000));
  const {RTICORE_DB:db}=await getRuntimeEnv<{RTICORE_DB?:D1DB}>();
  if(!db)throw new TrainerContractError('TRAINER_SYNC_UNAVAILABLE',503);
  const prior=await db.prepare('SELECT source_revision FROM rticore_trainers WHERE tenant_id=? AND id=?').bind(TENANT,t.trainerId).first<{source_revision:number}>();
  const known=prior?Number(prior.source_revision):0;
  if(known>t.revision)throw new TrainerContractError('STALE_REVISION',409);
  if(known<t.revision){
   const values=[t.registrationNumber,t.name,t.headline,t.email,t.whatsapp,t.city,JSON.stringify(t.academyCodes),JSON.stringify(t.deliveryModes),t.status,t.revision];
   const write=prior
    ?db.prepare('UPDATE rticore_trainers SET registration_number=?,name=?,headline=?,email=?,whatsapp=?,city=?,academy_codes=CAST(? AS jsonb),delivery_modes=CAST(? AS jsonb),status=?,source_revision=?,synced_at=now() WHERE tenant_id=? AND id=?').bind(...values,TENANT,t.trainerId)
    :db.prepare('INSERT INTO rticore_trainers(registration_number,name,headline,email,whatsapp,city,academy_codes,delivery_modes,status,source_revision,tenant_id,id) VALUES(?,?,?,?,?,?,CAST(? AS jsonb),CAST(? AS jsonb),?,?,?,?)').bind(...values,TENANT,t.trainerId);
   // The event log is append-only, so it never receives personal data.
   await atomicSales(db,'coalesce((SELECT source_revision FROM rticore_trainers WHERE tenant_id=? AND id=?),0)=CAST(? AS INTEGER)',[TENANT,t.trainerId,known],[write,operationEvent(db,'trainer',t.trainerId,'TRAINER_SYNC','rtiinstitute.id',{revision:t.revision,status:t.status})]);
  }
  return reply({ok:true,trainerId:t.trainerId,revision:t.revision});
 }catch(e){
  if(e instanceof TrainerContractError)return reply({ok:false,code:e.message},e.status);
  if(e instanceof RequestBodyError)return reply({ok:false,code:'INVALID_BODY'},e.status);
  return /constraint|CONFLICT|IMMUTABLE|could not serialize|deadlock detected/i.test(String(e))?reply({ok:false,code:'TRAINER_CONFLICT'},409):reply({ok:false,code:'TRAINER_SYNC_UNAVAILABLE'},503);
 }
}
