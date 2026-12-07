'use client';
import {useState} from 'react';
import {MoneyInput,transactionDate} from '@/components/ui/TransactionMoneyFields';
import {CURRENCIES,formatMoneyInput} from '@/lib/transaction-money';
type Props={rows:Record<string,unknown>[];identity:Record<string,unknown>;busy:boolean;execute:(body:Record<string,unknown>,message:string)=>Promise<void>};
const input='mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm';
const microDisplay=(value:unknown)=>{
 const s=String(value??'');
 if(!/^\d+$/.test(s))return '—';
 const padded=s.padStart(7,'0');
 return formatMoneyInput(padded.slice(0,-6)+'.'+padded.slice(-6));
};
export function FinanceExchangeRates({rows,identity,busy,execute}:Props){
 const [currency,setCurrency]=useState('USD');
 const [rate,setRate]=useState('');
 const [date,setDate]=useState(transactionDate);
 const [source,setSource]=useState('');
 const [notes,setNotes]=useState('');
 const [selected,setSelected]=useState('');
 const [error,setError]=useState('');
 const maker=identity.financeRole==='financial_controller'&&identity.canMake===true;
 const checker=['cfo','financial_controller'].includes(String(identity.financeRole))&&identity.canApprove===true&&identity.canCheck===true;
 const eligible=rows.filter(r=>r.status==='draft'&&String(r.created_by).toLowerCase()!==String(identity.email).toLowerCase()&&r.to_currency==='IDR');
 const submit=()=>{
  setError('');
  if(!/^\d{1,8}(?:\.\d{1,6})?$/.test(rate)||!date||source.trim().length<3){setError('Isi kurs positif, tanggal dan sumber kurs.');return;}
  const [whole,fraction='']=rate.split('.');
  const micro=BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0'));
  if(micro<=0n||micro>10000000000000n){setError('Kurs di luar batas kebijakan.');return;}
  void execute({action:'register_exchange_rate',from_currency:currency,to_currency:'IDR',effective_date:date,rate_micro:Number(micro),source_reference:source.trim()},'Draft kurs tercatat. Menunggu pemeriksa independen.');
 };
 return <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
  <div><h3 className="font-bold">Master Kurs Valuta Asing</h3><p className="mt-1 text-xs text-slate-500">Kurs referensi dalam IDR per satu unit valuta asing. Pengubahan master bersama mensyaratkan penugasan Finance di seluruh legal entity aktif. Kurs manual bukan kuotasi pasar otomatis.</p></div>
  {maker&&<div className="grid gap-3 sm:grid-cols-2">
   <label className="text-xs font-semibold">Valuta<select className={input} value={currency} disabled={busy} onChange={e=>setCurrency(e.target.value)}>{CURRENCIES.filter(c=>c!=='IDR').map(c=><option key={c}>{c}</option>)}</select></label>
   <label className="text-xs font-semibold">Kurs IDR per unit<MoneyInput label="Kurs master" className={input} decimals={6} value={rate} onChange={setRate} disabled={busy}/></label>
   <label className="text-xs font-semibold">Tanggal berlaku<input className={input} type="date" value={date} onChange={e=>setDate(e.target.value)} disabled={busy}/></label>
   <label className="text-xs font-semibold">Sumber kurs<input className={input} maxLength={120} value={source} onChange={e=>setSource(e.target.value)} disabled={busy}/></label>
   <button type="button" className="rounded-lg bg-slate-900 px-3 py-2 text-sm text-white" disabled={busy} onClick={submit}>Simpan draft kurs</button>
  </div>}
  {checker&&<div className="grid gap-2 border-t pt-3 sm:grid-cols-2">
   <label className="text-xs font-semibold">Draft untuk diperiksa<select className={input} value={selected} onChange={e=>setSelected(e.target.value)} disabled={busy}><option value="">Pilih draft</option>{eligible.map(r=><option key={String(r.id)} value={String(r.id)}>{String(r.from_currency)} · {String(r.effective_date)} · {microDisplay(r.rate_micro)}</option>)}</select></label>
   <label className="text-xs font-semibold">Catatan review<input className={input} maxLength={500} value={notes} onChange={e=>setNotes(e.target.value)} disabled={busy}/></label>
   <button type="button" className="rounded-lg bg-slate-900 px-3 py-2 text-sm text-white disabled:opacity-50" disabled={busy||!eligible.some(r=>String(r.id)===selected)||notes.trim().length<12} onClick={()=>void execute({action:'approve_exchange_rate',id:selected,review_notes:notes.trim()},'Kurs disetujui dan tercatat pada audit Finance.')}>Setujui kurs</button>
  </div>}
  {error&&<p role="alert" className="text-xs text-red-700">{error}</p>}
  <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr className="border-b">{['Valuta','Tanggal','Kurs IDR/unit','Sumber','Status'].map(x=><th className="px-2 py-2" key={x}>{x}</th>)}</tr></thead><tbody>{rows.filter(r=>r.to_currency==='IDR').map(r=><tr key={String(r.id)} className="border-b">{[r.from_currency,r.effective_date,microDisplay(r.rate_micro),r.source_reference,r.status].map((x,i)=><td key={i} className="px-2 py-2">{String(x??'—')}</td>)}</tr>)}{!rows.some(r=>r.to_currency==='IDR')&&<tr><td colSpan={5} className="p-3 text-slate-500">Belum ada master kurs.</td></tr>}</tbody></table></div>
 </section>;
}
