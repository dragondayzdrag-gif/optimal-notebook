import {useState,type FormEvent} from 'react';
import {Check} from 'lucide-react';
import {MAX_NOTE_TITLE,MAX_TEXT,type Note} from '../../../packages/shared/src/index';
import {createEntry,reviseNote} from './db';
import {noteIdentity,splitNoteText} from './notebook';
import {prepareFiles} from './fileData';
import {FilePicker,PendingFiles} from './Attachments';
import {scheduleSync} from './sync';

export function NoteEditor({previous,onSaved}:{previous?:Note;onSaved:(id:string)=>void}) {
  const initial=splitNoteText(previous?.text??'');
  const [title,setTitle]=useState(initial.title),[body,setBody]=useState(initial.body);
  const [files,setFiles]=useState<File[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function save(e:FormEvent) {
    e.preventDefault();if(busy)return;
    setBusy(true);setError('');
    try {
      const root=previous?noteIdentity(previous).rootId:crypto.randomUUID();
      const prepared=await prepareFiles(files,'note',root);
      const noteTitle=title.trim() || (!body.trim()?files[0]?.name.slice(0,MAX_NOTE_TITLE)??'':'');
      const id=previous?await reviseNote(previous,noteTitle,body,prepared):await createEntry(body,noteTitle,'notebook:note',root,prepared);
      void scheduleSync();
      onSaved(id);
    } catch(e){setError(e instanceof Error?e.message:'Не удалось сохранить заметку');}
    finally{setBusy(false);}
  }
  return <form className="form-stack note-editor" onSubmit={save}>
    <label>Название заметки<input autoFocus maxLength={MAX_NOTE_TITLE} value={title} onChange={e=>setTitle(e.target.value)} placeholder="Без названия" disabled={busy}/></label>
    <label>Текст заметки<textarea rows={8} value={body} onChange={e=>setBody(e.target.value)} placeholder="Начните писать…" disabled={busy} maxLength={MAX_TEXT-(title.trim()?title.trim().length+4:0)} onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();e.currentTarget.form?.requestSubmit();}}}/></label>
    <PendingFiles files={files} onChange={setFiles} disabled={busy}/><div className="editor-buttons"><FilePicker onFiles={next=>setFiles(old=>[...old,...next])} disabled={busy}/>
      <button className="primary" type="submit" disabled={busy||(!title.trim()&&!body.trim()&&!files.length)}><Check size={16}/>{busy?'Сохраняем…':'Сохранить заметку'}</button>
    </div>{error&&<p role="alert" className="error-text">{error}</p>}
  </form>;
}
