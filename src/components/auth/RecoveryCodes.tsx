'use client';
import {useState} from 'react';
/** Shown once. The codes exist only in this component's memory and are never stored in the browser. */
export function RecoveryCodes({codes,onDone,doneLabel}:{codes:string[];onDone:()=>void;doneLabel:string}){
 const [saved,setSaved]=useState(false),[notice,setNotice]=useState('');
 const text='Kode pemulihan RTICORE\nSetiap kode hanya dapat dipakai satu kali. Simpan di tempat aman, terpisah dari ponsel Anda.\n\n'+codes.join('\n')+'\n';
 async function copy(){try{await navigator.clipboard.writeText(text);setNotice('Kode disalin. Tempel di pengelola password Anda.');}catch{setNotice('Browser menolak menyalin. Unduh atau catat kode secara manual.');}}
 function download(){const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'})),link=document.createElement('a');link.href=url;link.download='kode-pemulihan-rticore.txt';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
 const button='min-h-11 flex-1 rounded-xl border border-slate-300 px-3 text-sm font-semibold text-slate-700';
 return <section aria-label="Kode pemulihan" className="mt-5 space-y-3">
  <h2 className="text-base font-bold">Simpan kode pemulihan Anda</h2>
  <p className="text-xs leading-5 text-slate-600">Kode ini membantu Anda masuk lagi bila lupa password atau kehilangan autentikator. Setiap kode berlaku satu kali dan <strong>hanya ditampilkan sekarang</strong>. Jangan simpan di ponsel yang sama dengan aplikasi autentikator.</p>
  <ul className="grid grid-cols-1 gap-1 rounded-xl bg-slate-100 p-3 text-center font-mono text-sm sm:grid-cols-2">{codes.map(code=><li key={code} className="select-all whitespace-nowrap">{code}</li>)}</ul>
  <div className="flex gap-2"><button type="button" className={button} onClick={copy}>Salin</button><button type="button" className={button} onClick={download}>Unduh .txt</button></div>
  {notice&&<p role="status" className="text-xs text-slate-700">{notice}</p>}
  <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={saved} onChange={e=>setSaved(e.target.checked)}/>Saya sudah menyimpan kode ini</label>
  <button type="button" disabled={!saved} onClick={onDone} className="min-h-12 w-full rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white disabled:opacity-60">{doneLabel}</button>
 </section>;
}
