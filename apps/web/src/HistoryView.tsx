import { useState } from 'react';
import { BookOpen, Check, ChevronDown, RefreshCw } from 'lucide-react';
import { type Group, type HistoryRow, type Version, sourceNames, sources } from './history';
import { type HistoryFeed } from './useHistory';
import { Modal } from './Modal';
import { NoteFolder } from './FolderControls';

const kinds:Record<string,string>={note:'Заметка',daily:'Дневник',reply:'Сохранённый ответ',task:'Задача',idea:'Идея',reminder:'Напоминание'};
const states:Record<string,string>={PENDING:'Запланировано',FIRED:'Наступил срок',SNOOZED:'Отложено',DONE:'Выполнено',CANCELLED:'Отменено'};
const stamp=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
export const historyDate=(value:number)=>Number.isFinite(new Date(value).getTime())?stamp.format(value):'Без даты';

export function historyLabel(v:Version) {
  const name=v.source==='library' && v.kind==='reply'?'Агент':sourceNames[v.source];
  const kind=v.kind==='task'&&v.done?'Выполненная задача':kinds[v.kind]??'Запись';
  return [name,kind,v.day,v.archived?'В архиве':''].filter(Boolean).join(' · ');
}

export function HistoryTools({feed,source,onSource}:{feed:HistoryFeed;source?:string;onSource?:(value:string)=>void}) {
  const failed=sources.filter(s=>feed.state[s]==='error');
  const partial=sources.filter(s=>feed.state[s]==='partial');
  const unconfigured=sources.filter(s=>feed.state[s]==='unconfigured');
  return <>
    <div className="history-tools">
      {onSource && <label className="history-filter">
        <BookOpen size={17} aria-hidden="true"/>
        <select aria-label="Источник записей" value={source} onChange={e=>onSource(e.target.value)}>
          <option value="all">Все источники</option>
          <option value="device">Vault Terminal</option>
          {sources.map(s=><option key={s} value={s}>{sourceNames[s]}</option>)}
        </select>
        <ChevronDown size={16} aria-hidden="true"/>
      </label>}
      <button type="button" className="text-button" onClick={feed.refresh} disabled={feed.loading} aria-label="Обновить записи">
        <RefreshCw size={16} className={feed.loading?'spinning':''}/>{feed.loading?'Загрузка…':'Обновить'}
      </button>
    </div>
    {!!failed.length && <p className="history-warning" role="status">Не удалось обновить {failed.map(s=>sourceNames[s]).join(', ')}. Доступные записи остаются в списке. Повторите обновление или откройте «Блокнот» через ярлык.</p>}
    {!!partial.length && <p className="history-warning" role="status">Часть записей пропущена при чтении из {partial.map(s=>sourceNames[s]).join(', ')}. Попробуйте обновить список.</p>}
    {!!unconfigured.length && <p className="history-warning" role="status">Проверьте подключение в AutoLive Notes для {unconfigured.map(s=>sourceNames[s]).join(', ')}.</p>}
  </>;
}

function ReminderState({group}:{group:Group}) {
  const original=group.versions.find(v=>v.source==='notebook');
  if(!original) return null;
  return <p className="history-due">{states[original.status??'']??(original.done?'Выполнено':'Срок')} · {historyDate(original.time)}</p>;
}

export function HistoryDialog({row,onClose}:{row:HistoryRow;onClose:()=>void}) {
  const {group,match}=row;
  const [selected,setSelected]=useState(match);
  const versions=group.versions;
  const title=selected.title;
  return <Modal title={kinds[selected.kind]??'Запись'} onClose={onClose}>
    <div className="note-detail-meta"><span>{sourceNames[selected.source]}</span><span>{historyDate(selected.time)}</span></div>
    {versions.length>1&&<label className="history-versions">Версия записи
      <select value={versions.indexOf(selected)} onChange={e=>setSelected(versions[Number(e.target.value)])}>
        {versions.map((v,i)=><option key={i} value={i}>{i+1}. {sourceNames[v.source]}</option>)}
      </select>
    </label>}
    <h3 className="history-title">{title}</h3>
    {selected.kind!=='reminder' && <NoteFolder row={row}/>}
    {selected.path && <p className="history-path">{selected.path}</p>}
    {selected.day && <p>День записи · {selected.day}</p>}
    {selected.kind==='reminder' && <ReminderState group={group}/>}
    <pre className="raw-text">{selected.body}</pre>
    {selected.text!==selected.body && <details className="note-history">
      <summary>Оригинал с метаданными</summary><pre className="raw-text">{selected.text}</pre>
    </details>}
    <p className="history-readonly"><Check size={16}/>Только просмотр. Оригинал остаётся в источнике.</p>
  </Modal>;
}
