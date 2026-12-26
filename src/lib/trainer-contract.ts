/** Contract rti-trainer/1: associate trainer master data sent one way from rtiinstitute.id. */
export type TrainerStatus='active'|'inactive'|'erased';
export type TrainerRecord={
 trainerId:string;revision:number;status:TrainerStatus;registrationNumber:string;name:string;
 headline:string|null;email:string|null;whatsapp:string|null;city:string|null;academyCodes:string[];deliveryModes:string[];
};
export class TrainerContractError extends Error {status:number;constructor(code:string,status=422){super(code);this.status=status;}}
const fail=():never=>{throw new TrainerContractError('INVALID_CONTRACT');};
const text=(x:unknown,re:RegExp,max=160):string=>typeof x==='string'&&x.length<=max&&re.test(x)&&!/[\u0000-\u001f\u007f]/.test(x)?x:fail();
const codes=(x:unknown,re:RegExp,max:number):string[]=>Array.isArray(x)&&x.length<=max&&new Set(x).size===x.length?x.map(v=>text(v,re,20)):fail();

export function trainerRecord(input:Record<string,unknown>):TrainerRecord{
 if(input.schemaVersion!=='rti-trainer/1'||input.sourceSystem!=='RTIINSTITUTE')fail();
 if(!Number.isSafeInteger(input.revision)||Number(input.revision)<1||Number(input.revision)>2147483647)fail();
 if(!['active','inactive','erased'].includes(String(input.status)))fail();
 const erased=input.status==='erased';
 // An erased trainer must arrive without contact data, so a sender bug cannot quietly keep it here.
 const contact=(x:unknown,re:RegExp,max?:number)=>erased?(x===null?null:fail()):text(x,re,max);
 return {
  trainerId:text(input.trainerId,/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  revision:Number(input.revision),status:input.status as TrainerStatus,
  registrationNumber:text(input.registrationNumber,/^AT-20\d\d-[0-9A-F]{10}$/),
  name:text(input.name,/\S{2}/),
  headline:contact(input.headline,/\S/),
  email:contact(input.email,/^[^\s@]+@[^\s@]+\.[^\s@]+$/,254),
  whatsapp:contact(input.whatsapp,/^\+?[\d\s()-]{9,20}$/),
  city:contact(input.city,/\S/),
  academyCodes:codes(input.academyCodes,/^[A-Z]{3}$/,12),
  deliveryModes:codes(input.deliveryModes,/^(?:INHOUSE|ONLINE|HYBRID)$/,3),
 };
}
