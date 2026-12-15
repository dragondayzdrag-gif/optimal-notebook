import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarCheck, ChevronLeft, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { Modal } from './Modal';
import { changeDay, getDay, shiftDay, validDay, type DayTask } from './dayTasks';

const longDate=new Intl.DateTimeFormat('ru-RU',{weekday:'long',day:'numeric',month:'long',timeZone:'UTC'});
const failure=(e:unknown)=>e instanceof Error && e.name==='Error'?e.message:'Не удалось сохранить дело на устройстве.';
type Editing={task:DayTask;day:string;remove:boolean};

export function DayPlan({visible,today}:{visible:boolean;today:string}) {
  const [picked,setPicked]=useState('');
  const [title,setTitle]=useState('');
  const [time,setTime]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [editing,setEditing]=useState<Editing>();
  const input=useRef<HTMLInputElement>(null);
  const day=picked||today;
  const tomorrow=shiftDay(today,1);
  const result=useLiveQuery(async()=>visible?{day,tasks:await getDay(day)}:undefined,[visible,day]);
  const tasks=result?.day===day?result.tasks:undefined;
  const ordered=useMemo(()=>[...tasks??[]].sort((a,b)=>Number(a.done)-Number(b.done) ||
    (a.time||'24:00').localeCompare(b.time||'24:00')),[tasks]);
  if(!visible) return null;
  const done=ordered.filter(t=>t.done).length;
  function select(date:string) {
    if(!validDay(date)) return;
    setError('');
    setPicked(date===today && !title && !time?'':date);
  }
  async function add() {
    if(busy||!title.trim()) return;
    setError('');setBusy(true);
    try {
      await changeDay(day,{type:'add',title,time});
      setTitle('');setTime('');
      if(day===today)setPicked('');
      requestAnimationFrame(()=>input.current?.focus());
    } catch(e) {setError(failure(e));}
    finally {setBusy(false);}
  }
  return <section className="day-plan" aria-label="Дела на выбранный день">
    <div className="page-heading">
      <div><h1>План на день</h1><p>{longDate.format(new Date(day+'T00:00:00Z'))}</p></div>
      <div className="day-picker">
        <button className="icon-button" disabled={busy||day==='0001-01-01'} aria-label="Предыдущий день" onClick={()=>select(shiftDay(day,-1))}><ChevronLeft size={21}/></button>
        <input aria-label="Дата плана" type="date" min="0001-01-01" max="9999-12-31" value={day} disabled={busy} onChange={e=>select(e.target.value)}/>
        <button className="icon-button" disabled={busy||day==='9999-12-31'} aria-label="Следующий день" onClick={()=>select(shiftDay(day,1))}><ChevronRight size={21}/></button>
      </div>
    </div>
    <div className="day-summary">
      <div className="tabs">
        <button aria-pressed={day===today} className={day===today?'active':''} disabled={busy} onClick={()=>select(today)}>Сегодня</button>
        <button aria-pressed={day===tomorrow} className={day===tomorrow?'active':''} disabled={busy} onClick={()=>select(tomorrow)}>Завтра</button>
      </div>
      <span aria-live="polite">Выполнено {done} из {ordered.length}</span>
    </div>
    <progress aria-label="Выполнение плана" value={done} max={ordered.length||1}/>
    <form className="day-entry" onSubmit={e=>{e.preventDefault();void add();}}>
      <input ref={input} aria-label="Новое дело" placeholder="Что нужно сделать?" value={title} maxLength={500}
        disabled={busy} onChange={e=>{setTitle(e.target.value);setPicked(day);}}/>
      <input type="time" aria-label="Время дела" title="Время (необязательно)" value={time} disabled={busy}
        onChange={e=>{setTime(e.target.value);setPicked(day);}}/>
      <button className="primary" type="submit" disabled={!title.trim()||busy}><Plus size={18}/>Добавить</button>
    </form>
    {error && <p role="alert" className="error-text">{error}</p>}
    {ordered.length ? <ul className="day-tasks">
      {ordered.map(task=><li className="day-task" key={task.id}>
        <label>
          <TaskCheckbox task={task} day={day} report={setError}/>
          <span>{task.time&&<time>{task.time}</time>}<span>{task.title}</span></span>
        </label>
        <button className="icon-button" title="Изменить дело" aria-label="Изменить дело" onClick={()=>setEditing({task,day,remove:false})}><Pencil size={17}/></button>
        <button className="icon-button" title="Удалить дело" aria-label="Удалить дело" onClick={()=>setEditing({task,day,remove:true})}><Trash2 size={17}/></button>
      </li>)}
    </ul> : tasks && <div className="empty-state"><div className="empty-icon"><CalendarCheck size={24}/></div>
      <h3>На этот день дел пока нет</h3><p>Добавьте первое дело. Время можно оставить пустым.</p></div>}
    <p className="muted-text">План хранится на этом устройстве. Для уведомления используйте «Напоминания».</p>
    {editing && <EditTask editing={editing} close={date=>{setEditing(undefined);if(date)select(date);}}/>}
  </section>;
}

function TaskCheckbox({task,day,report}:{task:DayTask;day:string;report:(message:string)=>void}) {
  const [checked,setChecked]=useState(task.done);
  useEffect(()=>setChecked(task.done),[task.done]);
  return <input type="checkbox" checked={checked} aria-label={task.title}
    onChange={e=>{
      const done=e.target.checked;
      report('');
      setChecked(done);
      void changeDay(day,{type:'check',id:task.id,done}).catch(e=>{
        setChecked(task.done);
        report(failure(e));
      });
    }}/>;
}

function EditTask({editing:{task,day,remove},close}:{editing:Editing;close:(to?:string)=>void}) {
  const [title,setTitle]=useState(task.title);
  const [time,setTime]=useState(task.time);
  const [to,setTo]=useState(day);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  async function submit() {
    if(busy) return;
    setBusy(true);
    try {
      await changeDay(day,remove?{type:'delete',previous:task}:{type:'edit',previous:task,title,time,to});
      close(remove?undefined:to);
    } catch(e){setError(failure(e));setBusy(false);}
  }
  return <Modal title={remove?'Удалить дело?':'Изменить дело'} onClose={()=>close()} closeDisabled={busy}>
    <form className="form-stack" onSubmit={e=>{e.preventDefault();void submit();}}>
      {remove?<p className="task-delete">{task.title}</p>:<>
        <label>Название дела<input required disabled={busy} maxLength={500} value={title} onChange={e=>setTitle(e.target.value)}/></label>
        <label>Дата дела<input type="date" required min="0001-01-01" max="9999-12-31" disabled={busy} value={to} onChange={e=>setTo(e.target.value)}/></label>
        <label>Время<input type="time" disabled={busy} value={time} onChange={e=>setTime(e.target.value)}/></label>
      </>}
      {error && <p role="alert" className="error-text">{error}</p>}
      <div className="editor-buttons">
        <button type="button" className="secondary" disabled={busy} onClick={()=>close()}>Отмена</button>
        <button className={remove?'secondary error-text':'primary'} disabled={busy||!title.trim()||!validDay(to)}>{remove?'Удалить':'Сохранить'}</button>
      </div>
    </form>
  </Modal>;
}
