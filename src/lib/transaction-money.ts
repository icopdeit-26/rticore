// Monetary inputs use canonical decimal strings; locale formatting never enters persistence.
export const CURRENCIES=['IDR','USD','EUR','SGD','JPY','GBP','AUD','CNY','HKD','MYR','SAR'] as const;
export type Currency=typeof CURRENCIES[number];
export type EstimateFX={currency:Currency;amount:string;rate:string;rate_date:string;rate_source:string};
export const FX_KEY='estimate_fx_snapshot';
export const isCurrency=(v:unknown):v is Currency=>typeof v==='string'&&(CURRENCIES as readonly string[]).includes(v);
export function currencyDecimals(c:Currency){return c==='IDR'||c==='JPY'?0:2;}
export function formatMoneyInput(raw:string):string{
 const [whole,fraction]=raw.split('.');
 return whole.replace(/\B(?=(\d{3})+(?!\d))/g,'.')+(fraction===undefined?'':','+fraction);
}
export function parseMoneyInput(display:string,decimals=2):string|null{
 const value=display.replace(/[.\s]/g,'');
 if(value==='')return '';
 if(!/^\d+(,\d*)?$/.test(value))return null;
 const [integer,fraction]=value.split(',');
 if(integer.length>15)return null;
 if(decimals===0&&fraction!==undefined){if(!/^0{1,2}$/.test(fraction))return null;return integer.replace(/^0+(?=\d)/,'');}
 if(fraction!==undefined&&fraction.length>decimals)return null;
 return integer.replace(/^0+(?=\d)/,'')+(fraction===undefined?'':'.'+fraction);
}
// Clipboard values must have valid Indonesian grouping; do not reinterpret US decimals.
export function parseMoneyPaste(text:string,decimals=2):string|null{
 const value=text.trim().replace(/^Rp\s*/i,'');
 if(!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/.test(value))return null;
 return parseMoneyInput(value,decimals);
}
export function formatMoney(value:number|string,currency:Currency='IDR'){
 const n=Number(value);if(!Number.isFinite(n))return '—';
 return new Intl.NumberFormat('id-ID',{style:'currency',currency,minimumFractionDigits:2,maximumFractionDigits:2}).format(n);
}
function decimalUnits(value:unknown,scale:number):bigint{
 if(typeof value!=='string'||!/^\d{1,15}(?:\.\d{1,6})?$/.test(value))throw Error('Nominal atau kurs tidak valid');
 const [integer,fraction='']=value.split('.');
 if(fraction.length>scale)throw Error('Presisi nominal atau kurs melebihi batas');
 return BigInt(integer)*10n**BigInt(scale)+BigInt(fraction.padEnd(scale,'0')||'0');
}
export function validateEstimateFX(input:unknown):{snapshot:EstimateFX;idr:number}{
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Data valuta transaksi tidak valid');
 const x=input as Partial<EstimateFX>;
 if(!isCurrency(x.currency))throw Error('Valuta tidak didukung');
 const minor=currencyDecimals(x.currency),amount=decimalUnits(x.amount,minor);
 const rate=decimalUnits(x.rate,6);
 if(amount<=0n||rate<=0n||rate>10000000000000n)throw Error('Nominal dan kurs wajib positif dan valid');
 if(x.currency==='IDR'&&rate!==1000000n)throw Error('Kurs Rupiah wajib 1');
 const date=typeof x.rate_date==='string'?x.rate_date:'';
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||Number.isNaN(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)throw Error('Tanggal kurs tidak valid');
 const source=typeof x.rate_source==='string'?x.rate_source.trim():'';
 if(!source||source.length>120)throw Error('Sumber kurs wajib diisi');
 const divisor=10n**BigInt(minor+6);
 const idr=(amount*rate+divisor/2n)/divisor;
 if(idr<=0n||idr>100000000000000n)throw Error('Ekuivalen IDR di luar batas');
 return {snapshot:{currency:x.currency,amount:x.amount!,rate:x.rate!,rate_date:date,rate_source:source},idr:Number(idr)};
}
export function readEstimateFX(fields:Record<string,string>,idr:number):EstimateFX|null{
 try{const value=validateEstimateFX(JSON.parse(fields[FX_KEY]||'null'));return value.idr===Number(idr)?value.snapshot:null;}catch{return null;}
}
export function stripEstimateFX(fields:Record<string,string>){
 const copy={...fields};delete copy[FX_KEY];return copy;
}
