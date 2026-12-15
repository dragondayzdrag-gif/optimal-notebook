import { memo, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowDown, Bell, BookOpen, CheckCheck, Cloud, FileText, Lightbulb, MessageSquare, Search, X } from 'lucide-react';
import { statusLabels, type Note, type VaultSearchResult } from '../../../packages/shared/src/index';
import { noteIdentity, splitNoteText } from './notebook';
import { api } from './sync';
import { browseRows, fold, type HistoryRow, type Row } from './history';
import { historyDate, historyLabel, HistoryTools } from './HistoryView';
import type { HistoryFeed } from './useHistory';
import { useFolderFilter, useFolders, type Selection } from './FolderControls';
import { folderKey } from './folders';

const stamp = new Intl.DateTimeFormat('ru-RU', {day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'});
export function date(value: string) {
  const instant = new Date(value);
  return Number.isNaN(instant.getTime()) ? 'Дата неизвестна' : stamp.format(instant);
}

export function Empty({icon,title,text}:{icon:ReactNode;title:string;text:string}) {
  return <div className="empty-state"><div className="empty-icon">{icon}</div><h3>{title}</h3><p>{text}</p></div>;
}

export function Tabs({value,onChange,items}:{value:string;onChange:(s:string)=>void;items:string[][]}) {
  return <div className="tabs">{items.map(([id,label])=>
    <button key={id} type="button" className={value===id?'active':''} onClick={()=>onChange(id)} aria-pressed={value===id}>{label}</button>
  )}</div>;
}

export function noteDisplayTitle(note: Note) {
  return note.text.trimStart().split('\n',1)[0].replace(/^#{1,6}\s+/, '') || 'Без названия';
}

// Поиск и подсветка используют одно буквальное сравнение. RAW всегда остаётся текстом.
function excerpt(text: string, needle: string, maxLength: number) {
  const index = needle ? fold(text).indexOf(needle) : -1;
  if (index < 0) return text.length > maxLength ? text.slice(0,maxLength)+'…' : text;
  const start = Math.max(0, index - 20);
  const end = Math.min(text.length, start + maxLength);
  const matchEnd = Math.min(index + needle.length, end);
  return <>{start > 0 && '…'}{text.slice(start,index)}<mark>{text.slice(index,matchEnd)}</mark>{text.slice(matchEnd,end)}{end < text.length && '…'}</>;
}

type ListProps = { notes: Note[]; onOpen:(note:Note)=>void };
const NoteRow = memo(function NoteRow({note,needle,onOpen,folder}:{note:Note;needle:string;onOpen:ListProps['onOpen'];folder?:string}) {
  const isIdea = noteIdentity(note).kind === 'idea';
  const Icon = isIdea ? Lightbulb : FileText;
  const {title,body} = splitNoteText(note.text);
  const headline = title || noteDisplayTitle(note);
  const firstLine = body.trimStart().split('\n',1)[0];
  const rest = title ? body.trimStart() : body.trimStart().slice(firstLine.length).trimStart();
  const preview = needle && !fold(headline).includes(needle) && !fold(rest).includes(needle)
    ? note.text : rest;
  return <button className="note-row" onClick={()=>onOpen(note)}>
    <span className={'note-icon'+(isIdea?' idea':'')}><Icon size={19}/></span>
    <span className="note-preview">
      <strong>{excerpt(headline,needle,120)}</strong>
      {preview && <span className="snippet">{excerpt(preview,needle,170)}</span>}
      <span className="note-meta">{isIdea?'Идея':'Заметка'} · {date(note.clientCreatedAt)}{folder&&<span className="folder-tag">{folder}</span>}</span>
    </span>
    <span className={'note-status '+(note.status==='SYNC_ERROR'?'warning':'')}>
      {note.serverReceivedAt?<CheckCheck size={16}/>:<span className="small-dot"/>}
      {statusLabels[note.status]}
    </span>
  </button>;
});

type HistoryAction = {onHistory:(row:HistoryRow)=>void};
function SavedRow({row,needle,onHistory,folder}:HistoryAction & {row:HistoryRow;needle:string;folder?:string}) {
  const {match:v,group}=row;
  const Icon=v.kind==='reminder'?Bell:v.source==='library'?MessageSquare:BookOpen;
  const text=v.body.trimStart();
  const first=text.split('\n',1)[0];
  const rest=first.replace(/^# /,'').trim()===v.title ? text.slice(first.length).trimStart() : text;
  const preview=needle && !fold(v.title).includes(needle) && !fold(rest).includes(needle)
    ? (fold(v.path).includes(needle)?v.path:v.text) : rest;
  return <button className="note-row history-row" onClick={()=>onHistory(row)}>
    <span className={'note-icon'+(v.source==='library'?' idea':'')}><Icon size={19}/></span>
    <span className="note-preview">
      <strong>{excerpt(v.title,needle,120)}</strong>
      {preview && <span className="snippet">{excerpt(preview,needle,170)}</span>}
      <span className="note-meta">{historyLabel(v)} · {historyDate(v.kind==='reminder'?group.time:v.time)}{folder&&<span className="folder-tag">{folder}</span>}</span>
    </span>
    {group.versions.length>1 && <span className="history-count">Версий · {group.versions.length}</span>}
  </button>;
}

const batch = 50;
export function NoteList({notes,needle='',onOpen,onHistory,selection}:HistoryAction & {notes:Row[];needle?:string;onOpen:ListProps['onOpen'];selection?:Selection}) {
  const [limit,setLimit] = useState(batch);
  const {index}=useFolders();
  return <>
    <div className="note-list">{notes.slice(0,limit).map(note=>{
      const key='group' in note?note.group.key:note.id;
      const folder=index.nameFor(note);
      const card='group' in note?
        <SavedRow key={key} row={note} needle={needle} onHistory={selection?.toggle??onHistory} folder={folder}/> :
        <NoteRow key={key} note={note} needle={needle} onOpen={selection?.toggle??onOpen} folder={folder}/>;
      if(!selection) return card;
      const label='group' in note?note.match.title:noteDisplayTitle(note);
      return <div key={key} className="selectable-note">
        <input type="checkbox" checked={selection.keys.has(folderKey(note))} aria-label={'Выбрать запись '+label.slice(0,120)}
          onChange={()=>selection.toggle(note)}/>
        {card}
      </div>;
    })}</div>
    {notes.length>limit && <button className="secondary more-notes" onClick={()=>setLimit(n=>n+batch)}>
      Показать ещё {Math.min(batch,notes.length-limit)}<ArrowDown size={16}/>
    </button>}
  </>;
}

type BrowserProps = ListProps & HistoryAction & {
  feed:HistoryFeed;
  scope:'notebook'|'inbox'|'ask';
  searchRef?:RefObject<HTMLInputElement|null>;
  empty:ReactNode;
  filter?:string;
};

export function NoteBrowser({scope,notes,onOpen,empty,searchRef,filter,feed,onHistory}:BrowserProps) {
  const [query,setQuery] = useState('');
  const [kind,setKind] = useState('all');
  const [results,setResults] = useState<VaultSearchResult[]>();
  const [searching,setSearching] = useState(false);
  const [error,setError] = useState('');
  const localRef = useRef<HTMLInputElement>(null);
  const inputRef = searchRef ?? localRef;
  const request = useRef(0);
  const needle = fold(query.trim());
  const global = scope === 'ask';
  const [chosen,setChosen]=useState('all');
  const showHistory=feed.enabled && (!filter || filter==='all');
  const source=showHistory ? chosen : 'all';
  const rows = useMemo(()=>browseRows(notes,showHistory?feed.notes:[],source,kind,needle),
    [notes,showHistory,feed.notes,source,kind,needle]);
  const scopeKey=JSON.stringify([needle,kind,filter,source]);
  const folders=useFolderFilter(rows,scopeKey);
  const {filtered}=folders;

  function change(text:string) {
    request.current++;
    setQuery(text);
    setResults(undefined);
    setSearching(false);
    setError('');
  }
  async function searchVault() {
    const id = ++request.current;
    setSearching(true);
    setResults(undefined);
    setError('');
    try {
      const result = await api<{results:VaultSearchResult[]}>('/api/v1/vault/search?q='+encodeURIComponent(query.trim()));
      if(request.current===id) setResults(result.results);
    } catch {
      if(request.current===id) setError('Не удалось получить результаты Obsidian. Проверьте подключение и повторите поиск.');
    } finally {
      if(request.current===id) setSearching(false);
    }
  }

  return <>
    <div className="search-controls">
      <div className="search-box">
        <Search size={19}/>
        <input ref={inputRef} autoFocus={global} value={query} onChange={e=>change(e.target.value)}
          aria-label={scope==='inbox'?'Поиск во входящих':'Поиск по заметкам'}
          placeholder={scope==='notebook'?'Поиск по заметкам':'Название или фраза из текста'}
          onKeyDown={e=>{if(e.key==='Escape')change('');}}/>
        {query && <button type="button" aria-label="Очистить поиск" className="icon-button" onClick={()=>{change('');inputRef.current?.focus();}}><X size={18}/></button>}
      </div>
      {global && <button className="secondary" disabled={searching||query.trim().length<2||query.trim().length>200} onClick={()=>void searchVault()}>
        <Cloud size={18}/>{searching?'Ищем…':'Искать в Obsidian'}
      </button>}
    </div>
    {global && <p className="search-caption">{query.trim().length>200?'Сократите запрос до 200 символов для поиска в Obsidian.':'На устройстве ищем сразу, даже без сети. Для поиска на сервере введите от двух символов и нажмите кнопку.'}</p>}
    {error && <p role="alert" className="error-text">{error}</p>}
    {results && <section className="vault-results">
      <h2>Копия Obsidian · {results.length}</h2>
      {results.length ? <div className="note-list">{results.map(r=>
        <article className="note-row" key={r.path}>
          <span className="note-icon"><FileText size={19}/></span>
          <div className="note-preview"><strong>{excerpt(r.path,needle,120)}</strong><p>{excerpt(r.excerpt,needle,350)}</p></div>
        </article>)}</div> : <p className="search-caption">Совпадений в последней выгрузке нет.</p>}
    </section>}
    {showHistory && <HistoryTools feed={feed} source={source} onSource={setChosen}/>}
    {folders.controls}
    <div className="browser-summary">
      {global && <Tabs value={kind} onChange={setKind} items={[['all','Все'],['idea','Идеи'],['note','Заметки']]}/>}
      <span aria-live="polite">{global&&!showHistory?'На устройстве':needle?'Найдено':'Записей'} · {filtered.length}</span>
    </div>
    {filtered.length ? <NoteList key={scopeKey+folders.value} notes={filtered} needle={needle} onOpen={onOpen} onHistory={onHistory} selection={folders.selection}/> :
      showHistory && feed.loading ? <p role="status">Загружаем записи…</p> :
      needle || kind!=='all' || source!=='all' || folders.value ? <div className="no-results">
        <Empty icon={<Search size={24}/>} title="Совпадений нет" text={folders.value?'Посмотрите все папки или измените фильтры.':'Попробуйте часть слова или сбросьте фильтр.'}/>
        <button className="secondary" onClick={()=>{change('');setKind('all');setChosen('all');folders.reset();inputRef.current?.focus();}}>Сбросить поиск</button>
      </div> : empty}
  </>;
}

export function PreviousReminders({feed,onHistory}:HistoryAction & {feed:HistoryFeed}) {
  const [query,setQuery]=useState('');
  const needle=fold(query.trim());
  const rows=useMemo(()=>browseRows([],feed.reminders,'all','all',needle),[feed.reminders,needle]);
  if(!feed.enabled) return null;
  return <details className="old-reminders">
    <summary>Старые напоминания · {feed.reminders.length}</summary>
    <p className="search-caption">Только для просмотра. Повторных уведомлений не будет.</p>
    <div className="search-box"><Search size={18}/><input aria-label="Поиск по старым напоминаниям" placeholder="Поиск по старым напоминаниям" value={query} onChange={e=>setQuery(e.target.value)}/></div>
    <HistoryTools feed={feed}/>
    {rows.length ? <NoteList key={needle} notes={rows} needle={needle} onOpen={()=>{}} onHistory={onHistory}/> :
      <p className="search-caption">{feed.loading?'Загружаем…':needle?'Совпадений нет':'Нет старых напоминаний'}</p>}
  </details>;
}
