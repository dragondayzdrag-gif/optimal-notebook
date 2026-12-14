import {useCallback,useId,useLayoutEffect,useRef,useState,type FormEvent} from 'react';
import {Check} from 'lucide-react';
import {MAX_NOTE_TITLE,MAX_TEXT,type Note} from '../../../packages/shared/src/index';
import {createEntry,reviseNote} from './db';
import {noteIdentity,splitNoteText} from './notebook';
import {prepareFiles} from './fileData';
import {FilePicker,PendingFiles} from './Attachments';
import {Modal} from './Modal';
import {scheduleSync} from './sync';

interface Props {
  title: string;
  previous?: Note;
  onSaved: (id:string) => void;
  onClose: () => void;
}

export function NoteEditor({title:heading,previous,onSaved,onClose}:Props) {
  const [initial]=useState(()=>splitNoteText(previous?.text??''));
  const [title,setTitle]=useState(initial.title),[body,setBody]=useState(initial.body);
  const [files,setFiles]=useState<File[]>([]),[busy,setBusy]=useState(false);
  const [error,setError]=useState<{message:string}>();
  const [confirming,setConfirming]=useState(false);
  const titleInput=useRef<HTMLInputElement>(null);
  const lastControl=useRef<HTMLElement>(null);
  const resumeButton=useRef<HTMLButtonElement>(null);
  const errorMessage=useRef<HTMLParagraphElement>(null);
  const descriptionId=useId();

  useLayoutEffect(()=>{
    if(confirming) resumeButton.current?.focus();
    else (lastControl.current?.isConnected ? lastControl.current : titleInput.current)?.focus();
  },[confirming]);

  useLayoutEffect(()=>{
    if(error && !confirming) errorMessage.current?.scrollIntoView({block:'nearest'});
  },[error,confirming]);

  const changed=title!==initial.title || body!==initial.body || files.length>0;
  const dismiss=useCallback(()=>{
    if(confirming) setConfirming(false);
    else if(changed) setConfirming(true);
    else onClose();
  },[confirming,changed,onClose]);

  async function save(e:FormEvent) {
    e.preventDefault();if(busy || confirming)return;
    setBusy(true);setError(undefined);
    try {
      const root=previous?noteIdentity(previous).rootId:crypto.randomUUID();
      const prepared=await prepareFiles(files,'note',root);
      const noteTitle=title.trim() || (!body.trim()?files[0]?.name.slice(0,MAX_NOTE_TITLE)??'':'');
      const id=previous?await reviseNote(previous,noteTitle,body,prepared):await createEntry(body,noteTitle,'notebook:note',root,prepared);
      void scheduleSync();
      onSaved(id);
    } catch(e){setError({message:e instanceof Error?e.message:'Не удалось сохранить заметку'});}
    finally{setBusy(false);}
  }
  return <Modal title={confirming?'Закрыть без сохранения?':heading} onClose={dismiss} closeDisabled={busy}>
    {confirming&&<section className="editor-discard-confirmation">
      <p id={descriptionId}>
        {previous?'Останется последняя сохранённая версия заметки.':'Черновик заметки будет потерян.'}
        {files.length>0&&' Новые вложения не сохранятся.'}
      </p>
      <div className="editor-buttons">
        <button ref={resumeButton} type="button" className="primary" aria-describedby={descriptionId} onClick={()=>setConfirming(false)}>Продолжить редактирование</button>
        <button type="button" className="secondary" onClick={onClose}>Закрыть без сохранения</button>
      </div>
    </section>}
    {/* Сохраняем выделение и историю отмены в полях при возврате к заметке. */}
    <div hidden={confirming}>
      <form className="form-stack note-editor" onSubmit={save} onFocus={event=>{
        if(event.target instanceof HTMLElement) lastControl.current=event.target;
      }}>
        <label>Название заметки<input ref={titleInput} maxLength={MAX_NOTE_TITLE} value={title} onChange={e=>setTitle(e.target.value)} placeholder="Без названия" disabled={busy}/></label>
        <label>Текст заметки<textarea rows={8} value={body} onChange={e=>setBody(e.target.value)} placeholder="Начните писать…" disabled={busy} maxLength={MAX_TEXT-(title.trim()?title.trim().length+4:0)} onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();e.currentTarget.form?.requestSubmit();}}}/></label>
        <PendingFiles files={files} onChange={setFiles} disabled={busy}/>
        <div className="editor-buttons">
          <FilePicker onFiles={next=>setFiles(old=>[...old,...next])} disabled={busy}/>
          <button className="primary" type="submit" disabled={busy||(!title.trim()&&!body.trim()&&!files.length)}><Check size={16}/>{busy?'Сохраняем…':'Сохранить заметку'}</button>
        </div>
        {error&&<p ref={errorMessage} role="alert" className="error-text">{error.message}</p>}
      </form>
    </div>
  </Modal>;
}
