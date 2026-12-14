import { memo, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowDown, CheckCheck, Cloud, FileText, Lightbulb, Search, X } from 'lucide-react';
import { statusLabels, type Note, type VaultSearchResult } from '../../../packages/shared/src/index';
import { noteIdentity, splitNoteText } from './notebook';
import { api } from './sync';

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
  const index = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (index < 0) return text.length > maxLength ? text.slice(0,maxLength)+'…' : text;
  const start = Math.max(0, index - 20);
  const end = Math.min(text.length, start + maxLength);
  const matchEnd = Math.min(index + needle.length, end);
  return <>{start > 0 && '…'}{text.slice(start,index)}<mark>{text.slice(index,matchEnd)}</mark>{text.slice(matchEnd,end)}{end < text.length && '…'}</>;
}

type ListProps = { notes: Note[]; onOpen:(note:Note)=>void };
const NoteRow = memo(function NoteRow({note,needle,onOpen}:{note:Note;needle:string;onOpen:ListProps['onOpen']}) {
  const isIdea = noteIdentity(note).kind === 'idea';
  const Icon = isIdea ? Lightbulb : FileText;
  const {title,body} = splitNoteText(note.text);
  const headline = title || noteDisplayTitle(note);
  const firstLine = body.trimStart().split('\n',1)[0];
  const rest = title ? body.trimStart() : body.trimStart().slice(firstLine.length).trimStart();
  const preview = needle && !headline.toLowerCase().includes(needle) && !rest.toLowerCase().includes(needle)
    ? note.text : rest;
  return <button className="note-row" onClick={()=>onOpen(note)}>
    <span className={'note-icon'+(isIdea?' idea':'')}><Icon size={19}/></span>
    <span className="note-preview">
      <strong>{excerpt(headline,needle,120)}</strong>
      {preview && <span className="snippet">{excerpt(preview,needle,170)}</span>}
      <span className="note-meta">{isIdea?'Идея':'Заметка'} · {date(note.clientCreatedAt)}</span>
    </span>
    <span className={'note-status '+(note.status==='SYNC_ERROR'?'warning':'')}>
      {note.serverReceivedAt?<CheckCheck size={16}/>:<span className="small-dot"/>}
      {statusLabels[note.status]}
    </span>
  </button>;
});

const batch = 50;
export function NoteList({notes,needle='',onOpen}:ListProps & {needle?:string}) {
  const [limit,setLimit] = useState(batch);
  return <>
    <div className="note-list">{notes.slice(0,limit).map(note=>
      <NoteRow key={note.id} note={note} needle={needle} onOpen={onOpen}/>
    )}</div>
    {notes.length>limit && <button className="secondary more-notes" onClick={()=>setLimit(n=>n+batch)}>
      Показать ещё {Math.min(batch,notes.length-limit)}<ArrowDown size={16}/>
    </button>}
  </>;
}

type BrowserProps = ListProps & {
  scope:'notebook'|'inbox'|'ask';
  searchRef?:RefObject<HTMLInputElement|null>;
  empty:ReactNode;
  filter?:string;
};

export function NoteBrowser({scope,notes,onOpen,empty,searchRef,filter}:BrowserProps) {
  const [query,setQuery] = useState('');
  const [kind,setKind] = useState('all');
  const [results,setResults] = useState<VaultSearchResult[]>();
  const [searching,setSearching] = useState(false);
  const [error,setError] = useState('');
  const localRef = useRef<HTMLInputElement>(null);
  const inputRef = searchRef ?? localRef;
  const request = useRef(0);
  const needle = query.trim().toLowerCase();
  const global = scope === 'ask';
  const filtered = useMemo(()=>!needle && kind==='all' ? notes : notes.filter(n=>
    (kind==='all' || noteIdentity(n).kind===kind) && (!needle || n.text.toLowerCase().includes(needle))
  ),[notes,kind,needle]);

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
    <div className="browser-summary">
      {global && <Tabs value={kind} onChange={setKind} items={[['all','Все'],['idea','Идеи'],['note','Заметки']]}/>}
      <span aria-live="polite">{global?'На устройстве':needle?'Найдено':'Записей'} · {filtered.length}</span>
    </div>
    {filtered.length ? <NoteList key={JSON.stringify([needle,kind,filter])} notes={filtered} needle={needle} onOpen={onOpen}/> :
      needle || kind!=='all' ? <div className="no-results">
        <Empty icon={<Search size={24}/>} title="Совпадений нет" text="Попробуйте часть слова или сбросьте фильтр."/>
        <button className="secondary" onClick={()=>{change('');setKind('all');inputRef.current?.focus();}}>Сбросить поиск</button>
      </div> : empty}
  </>;
}
