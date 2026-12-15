import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Check, ChevronDown, Folder, FolderInput, FolderOpen, FolderPlus, ListChecks, Pencil, Trash2 } from 'lucide-react';
import { db } from './db';
import { Modal } from './Modal';
import { createFolder, deleteFolder, emptyFolders, folderKey, moveToFolder, renameFolder, seedFolders, type FolderState } from './folders';
import type { Row } from './history';

type Folder = FolderState['folders'][number];
type Action = {mode:'move';keys:string[];done?:()=>void} | {mode:'create'} |
  {mode:'rename'|'delete';folder:Folder};

function folderIndex(data:FolderState) {
  const names=new Map(data.folders.map(f=>[f.id,f.name]));
  const idFor=(row:Row)=>data.assignments[folderKey(row)] ?? 'none';
  return {folders:data.folders,idFor,nameFor:(row:Row)=>names.get(idFor(row))};
}
const FolderContext=createContext({index:folderIndex(emptyFolders),open:(_action:Action)=>{}});
export const useFolders=()=>useContext(FolderContext);

async function loadInitialFolders(signal:AbortSignal) {
  if(location.origin!=='http://127.0.0.1:5189' || (await db.meta.get('folders:seeded:v1'))?.value || signal.aborted) return;
  const response=await fetch('/api/local-history/folders',{
    headers:{'X-VT-History':'1'}, mode:'same-origin',credentials:'omit',cache:'no-store',redirect:'error',
    signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])
  });
  if(response.status===204 || response.status===404) return;
  if(!response.ok) throw Error();
  const data=await response.json();
  if(!signal.aborted) await seedFolders(data);
}

export function FolderProvider({children}:{children:ReactNode}) {
  const state=useLiveQuery(async()=>(await db.meta.get('folders:v1'))?.value as FolderState|undefined,[]);
  const index=useMemo(()=>folderIndex(state??emptyFolders),[state]);
  const [action,setAction]=useState<Action>();
  const context=useMemo(()=>({index,open:setAction}),[index]);
  const [failed,setFailed]=useState(false);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setFailed(false);
    void loadInitialFolders(controller.signal).catch(()=>{if(!controller.signal.aborted)setFailed(true);});
    return ()=>controller.abort();
  },[attempt]);
  return <FolderContext.Provider value={context}>
    {children}
    {failed && <div role="alert" className="toast folder-failure">Не удалось загрузить папки с ПК.
      <button className="text-button" onClick={()=>setAttempt(n=>n+1)}>Повторить</button>
      <button className="icon-button" aria-label="Скрыть ошибку папок" onClick={()=>setFailed(false)}>×</button>
    </div>}
    {action && <FolderDialog action={action} onClose={()=>setAction(undefined)}/>}
  </FolderContext.Provider>;
}

export function NoteFolder({row}:{row:Row}) {
  const {index,open}=useFolders();
  const name=index.nameFor(row);
  return <button className="folder-link" aria-label="Переместить в папку"
    onClick={()=>open({mode:'move',keys:[folderKey(row)]})}>
    <FolderOpen size={17}/><span>{name??'Без папки'}</span><span>{name?'Изменить':'В папку'}</span>
  </button>;
}

function FolderDialog({action,onClose}:{action:Action;onClose:()=>void}) {
  const {index}=useFolders();
  const [name,setName]=useState(action.mode==='rename'?action.folder.name:'');
  const [adding,setAdding]=useState(false);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const moving=action.mode==='move';
  const titles={create:'Новая папка',rename:'Переименовать папку',delete:'Удалить папку?',move:'Переместить в папку'};
  async function save(change:()=>Promise<unknown>) {
    if(busy) return;
    setError('');setBusy(true);
    try {
      await change();
      if(action.mode==='move') action.done?.();
      onClose();
    } catch(e) {
      setError(e instanceof Error && e.name==='Error'?e.message:'Не удалось сохранить папки. Попробуйте ещё раз.');
      setBusy(false);
    }
  }
  return <Modal title={titles[action.mode]} onClose={onClose} closeDisabled={busy}>
    {action.mode==='delete' ? <div className="form-stack">
      <p className="confirm-folder">Папка «{action.folder.name}» исчезнет. Все записи в ней останутся в разделе «Без папки».</p>
      <div className="editor-buttons">
        <button className="secondary" disabled={busy} onClick={onClose}>Отмена</button>
        <button className="secondary error-text" disabled={busy} onClick={()=>void save(()=>deleteFolder(action.folder.id))}>Удалить папку</button>
      </div>
    </div> : moving && !adding ? <>
      <button className="text-button" disabled={busy} onClick={()=>{setAdding(true);setError('');}}><FolderPlus size={18}/>Новая папка</button>
      <div className="folder-options">
        {[...index.folders,{id:'none',name:'Без папки'}].map(folder=>
          <button key={folder.id} disabled={busy} onClick={()=>void save(()=>moveToFolder(action.keys,folder.id==='none'?null:folder.id))}>
            <Folder size={17}/><span>{folder.name}</span>
          </button>)}
      </div>
    </> : <form className="form-stack" onSubmit={e=>{
      e.preventDefault();
      void save(()=>action.mode==='rename'?renameFolder(action.folder.id,name):createFolder(name,moving?action.keys:[]));
    }}>
      <label>Название папки<input autoFocus required maxLength={80} value={name} onChange={e=>setName(e.target.value)} disabled={busy}/></label>
      <div className="editor-buttons">
        <button type="submit" className="primary" disabled={!name.trim()||busy}><Check size={17}/>
          {action.mode==='rename'?'Сохранить':moving?'Создать и переместить':'Создать'}</button>
        <button type="button" className="secondary" disabled={busy} onClick={()=>{if(moving){setAdding(false);setError('');}else onClose();}}>Отмена</button>
      </div>
    </form>}
    {error && <p role="alert" className="error-text">{error}</p>}
    <p className="folder-hint">Папки сохраняются в этом браузере или приложении. Исходные файлы остаются на месте.</p>
  </Modal>;
}

export type Selection={keys:Set<string>;toggle:(row:Row)=>void};

export function useFolderFilter(rows:Row[],scopeKey:string) {
  const {index,open}=useFolders();
  const [chosen,setChosen]=useState('');
  const folder=index.folders.find(f=>f.id===chosen);
  const value=folder?.id??(chosen==='none'?'none':'');
  const [marked,setMarked]=useState<Set<string>>();
  useEffect(()=>setMarked(undefined),[scopeKey,value]);
  const counts=useMemo(()=>{
    const result=new Map<string,number>();
    for(const row of rows) {
      const id=index.idFor(row);
      result.set(id,(result.get(id)??0)+1);
    }
    return result;
  },[rows,index]);
  const filtered=useMemo(()=>value?rows.filter(r=>index.idFor(r)===value):rows,[index,rows,value]);
  const available=useMemo(()=>marked?new Set(filtered.map(folderKey)):undefined,[filtered,!!marked]);
  const selected=new Set([...marked??[]].filter(key=>available?.has(key)));
  const selection=marked?{keys:selected,toggle:(row:Row)=>{
    const key=folderKey(row),next=new Set(selected);
    if(!next.delete(key)) next.add(key);
    setMarked(next);
  }}:undefined;
  const controls=<div className="folder-tools">
    <label className="history-filter">
      <FolderOpen size={17}/>
      <select aria-label="Фильтр по папке" value={value} onChange={e=>setChosen(e.target.value)}>
        <option value="">Все папки · {rows.length}</option>
        <option value="none">Без папки · {counts.get('none')??0}</option>
        {index.folders.map(f=><option key={f.id} value={f.id}>{f.name} · {counts.get(f.id)??0}</option>)}
      </select>
      <ChevronDown size={16}/>
    </label>
    {folder && <div className="folder-edit">
      <button className="icon-button" aria-label="Переименовать папку" title="Переименовать папку" onClick={()=>open({mode:'rename',folder})}><Pencil size={17}/></button>
      <button className="icon-button" aria-label="Удалить папку" title="Удалить папку" onClick={()=>open({mode:'delete',folder})}><Trash2 size={17}/></button>
    </div>}
    <button className="text-button" onClick={()=>open({mode:'create'})}><FolderPlus size={17}/>Новая папка</button>
    <button className="text-button" disabled={!marked&&!filtered.length} onClick={()=>setMarked(marked?undefined:new Set())}>
      <ListChecks size={17}/>{marked?'Отмена':'Выбрать'}
    </button>
    {marked && <div className="folder-selection">
      <span aria-live="polite">Выбрано · {selected.size}</span>
      <button className="text-button" onClick={()=>setMarked(selected.size===available?.size?new Set():available)}>
        {selected.size===available?.size?'Снять выбор':'Выбрать все'}
      </button>
      <button className="primary" disabled={!selected.size} onClick={()=>open({mode:'move',keys:[...selected],done:()=>setMarked(undefined)})}>
        <FolderInput size={17}/>Переместить
      </button>
    </div>}
  </div>;
  return {value,filtered,controls,selection,reset:()=>setChosen('')};
}
