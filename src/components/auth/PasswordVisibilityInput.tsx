'use client';
import {useState,type InputHTMLAttributes} from 'react';
import {Eye,EyeOff} from 'lucide-react';

type Props=Omit<InputHTMLAttributes<HTMLInputElement>,'type'>;
export function PasswordVisibilityInput({className='',disabled,...props}:Props){
 const [visible,setVisible]=useState(false);
 const revealed=visible&&!disabled;
 return <span className="relative mt-1 block w-full">
  <input {...props} disabled={disabled} type={revealed?'text':'password'} className={className+' !mt-0 !pr-14'}/>
  <button type="button" aria-label={revealed?'Sembunyikan password':'Tampilkan password'} aria-pressed={revealed} disabled={disabled}
   className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:opacity-50"
   onClick={()=>setVisible(v=>!v)}>
   {revealed?<EyeOff size={20} aria-hidden="true"/>:<Eye size={20} aria-hidden="true"/>}
  </button>
 </span>;
}
