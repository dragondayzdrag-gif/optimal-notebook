import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Download, File, Paperclip, Play, X } from 'lucide-react';
import type { AttachmentInput } from '../../../packages/shared/src/index';
import { db, attachFiles } from './db';
import { prepareFiles, type StoredAttachment } from './fileData';
import { getFileBlob } from './fileSync';
import { scheduleSync } from './sync';
import { isNativeAndroid, saveNativeAttachment } from './native';

export function fileSize(bytes:number) {
  return bytes<1024 ? bytes+' Б' : bytes<1048576 ? Math.ceil(bytes/1024)+' КиБ' : (bytes/1048576).toLocaleString('ru',{maximumFractionDigits:1})+' МиБ';
}
export function FilePicker({onFiles,disabled=false}:{onFiles:(files:File[])=>void;disabled?:boolean}) {
  const ref=useRef<HTMLInputElement>(null);
  return <>
    <input ref={ref} type="file" multiple hidden aria-label="Выбрать файлы" disabled={disabled} onChange={event=>{
      onFiles(Array.from(event.currentTarget.files??[]));event.currentTarget.value='';
    }}/>
    <button className="secondary attachment-picker" type="button" disabled={disabled} onClick={()=>ref.current?.click()}><Paperclip size={16}/>Прикрепить файл</button>
  </>;
}
export function PendingFiles({files,onChange,disabled=false}:{files:File[];onChange:(files:File[])=>void;disabled?:boolean}) {
  if(!files.length)return null;
  return <ul className="file-list">{files.map((f,i)=><li className="file-line" key={i}>
    <File size={16}/><span className="file-name">{f.name}<small>{fileSize(f.size)}</small></span>
    <button type="button" className="icon-button" disabled={disabled} aria-label={'Убрать '+f.name} onClick={()=>onChange(files.filter((_,index)=>index!==i))}><X size={15}/></button>
  </li>)}</ul>;
}

function FileRow({file,onTranscribe,working}:{file:StoredAttachment;onTranscribe?:(file:StoredAttachment)=>Promise<void>;working:boolean}) {
  const [url,setUrl]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>()=>{if(url)URL.revokeObjectURL(url);},[url]);
  const audio=file.mimeType.startsWith('audio/');
  async function act(action:'play'|'download'|'text') {
    setBusy(true);setError('');
    try {
      if(action==='text') {await onTranscribe?.(file);return;}
      const blob=await getFileBlob(file);
      if(action==='play') {setUrl(URL.createObjectURL(blob));return;}
      if(isNativeAndroid()){await saveNativeAttachment(file.filename,blob);return;}
      const temporary=URL.createObjectURL(blob);
      const a=document.createElement('a');a.href=temporary;a.download=file.filename;a.click();
      setTimeout(()=>URL.revokeObjectURL(temporary),30000);
    } catch(e) {setError(e instanceof Error?e.message:'Не удалось открыть вложение');}
    finally {setBusy(false);}
  }
  return <li className="file-card">
    <div className="file-line"><Paperclip size={16}/><span className="file-name">{file.filename}<small>{fileSize(file.size)} · {file.transfer==='pending'?'На устройстве':file.transfer==='remote'?'На сервере':'Синхронизирован'}</small></span>
    <button type="button" className="icon-button" disabled={busy} aria-label={'Скачать '+file.filename} onClick={()=>void act('download')}><Download size={17}/></button></div>
    {audio&&<div className="audio-actions">{!url&&<button type="button" className="text-button" disabled={busy} onClick={()=>void act('play')}><Play size={14}/>Прослушать</button>}{onTranscribe&&<button type="button" className="text-button" disabled={busy||working} onClick={()=>void act('text')}>Расшифровать</button>}</div>}
    {url&&<audio controls src={url} autoPlay/>}{(error||file.lastError)&&<p className="error-text">{error||file.lastError}</p>}
  </li>;
}
export function Attachments({targetId,targetType,onTranscribe,working=false,editable=true}:{targetId:string;targetType:AttachmentInput['targetType'];onTranscribe?:(file:StoredAttachment)=>Promise<void>;working?:boolean;editable?:boolean}) {
  const files=useLiveQuery(()=>db.attachments.where('targetId').equals(targetId).filter(f=>f.targetType===targetType).sortBy('clientCreatedAt'),[targetId,targetType])??[];
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function add(files:File[]) {
    if(!files.length)return;
    setBusy(true);setError('');
    try {await attachFiles(await prepareFiles(files,targetType,targetId));void scheduleSync();}
    catch(e){setError(e instanceof Error?e.message:'Не удалось прикрепить файл');}
    finally{setBusy(false);}
  }
  return <section className="attachments"><h3>Вложения{files.length>0&&<small> · {files.length}</small>}</h3>
    {files.length>0&&<ul className="file-list">{files.map(file=><FileRow key={file.id} file={file} onTranscribe={onTranscribe} working={working}/>)}</ul>}
    {editable&&<FilePicker onFiles={files=>void add(files)} disabled={busy}/>}
    {error&&<p role="alert" className="error-text">{error}</p>}
  </section>;
}
