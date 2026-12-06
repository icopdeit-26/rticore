'use client';
import {useState} from 'react';
import {CURRENCIES,currencyDecimals,formatMoneyInput,parseMoneyInput,formatMoney,validateEstimateFX,type Currency,type EstimateFX} from '@/lib/transaction-money';
export function MoneyInput({value,onChange,decimals=0,className,disabled,label}:{value:string;onChange:(v:string)=>void;decimals?:number;className?:string;disabled?:boolean;label:string}){
 const [focused,setFocused]=useState(false);
 const display=formatMoneyInput(value);
 return <input aria-label={label} type="text" inputMode={decimals?'decimal':'numeric'} className={className} disabled={disabled} value={!focused&&value&&decimals===0?display+',00':display} onFocus={()=>setFocused(true)} onBlur={()=>{setFocused(false);if(value.endsWith('.'))onChange(value.slice(0,-1));}} onChange={e=>{const v=parseMoneyInput(e.target.value,decimals);if(v!==null)onChange(v);}}/>;
}
export function transactionDate(){return new Date(Date.now()+7*3600000).toISOString().slice(0,10);}
export function idrEstimate(amount=''):EstimateFX{return {currency:'IDR',amount,rate:'1',rate_date:transactionDate(),rate_source:'IDR'};}
export function TransactionMoneyFields({value,onChange,className,disabled,label}:{value:EstimateFX;onChange:(v:EstimateFX)=>void;className:string;disabled?:boolean;label:string}){
 let total:number|null=null;try{total=validateEstimateFX(value).idr;}catch{}
 const patch=(p:Partial<EstimateFX>)=>onChange({...value,...p});
 return <div className="min-w-0 space-y-2">
  <label className="block text-xs font-bold">{label}
   <div className="flex gap-2"><select aria-label="Valuta transaksi" className={className+' max-w-24'} disabled={disabled} value={value.currency} onChange={e=>{const currency=e.target.value as Currency;onChange(currency==='IDR'?idrEstimate():{currency,amount:'',rate:'',rate_date:transactionDate(),rate_source:''});}}>{CURRENCIES.map(c=><option key={c} value={c}>{c}</option>)}</select>
   <MoneyInput label={label} className={className} value={value.amount} decimals={currencyDecimals(value.currency)} onChange={amount=>patch({amount})} disabled={disabled}/></div>
  </label>
  {value.currency!=='IDR'&&<div className="grid gap-2 sm:grid-cols-2">
   <label className="text-xs font-semibold">Kurs (IDR per 1 {value.currency})<MoneyInput label="Kurs transaksi" className={className} decimals={6} disabled={disabled} value={value.rate} onChange={rate=>patch({rate})}/></label>
   <label className="text-xs font-semibold">Tanggal kurs<input type="date" aria-label="Tanggal kurs" className={className} disabled={disabled} value={value.rate_date} onChange={e=>patch({rate_date:e.target.value})}/></label>
   <label className="text-xs font-semibold sm:col-span-2">Sumber kurs / referensi transaksi<input className={className} maxLength={120} disabled={disabled} value={value.rate_source} placeholder="Contoh: kurs bank sesuai deal" onChange={e=>patch({rate_source:e.target.value})}/></label>
  </div>}
  <p className="text-xs text-slate-600" role="status">Ekuivalen IDR: {total===null?'—':formatMoney(total)}{value.currency!=='IDR'?' · Kurs disimpan sesuai transaksi':''}</p>
 </div>;
}
