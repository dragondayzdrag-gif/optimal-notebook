import { db, type VaultDB } from './db';

export type DayTask={id:string;title:string;time:string;done:boolean};
const dayKey=(day:string)=>'plan:v1:'+day;

export function validDay(day:string) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day) || day.startsWith('0000')) return false;
  const date=new Date(day+'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10)===day;
}

// Входная дата уже местная. Переходим между календарными днями независимо от смены часового пояса.
export function shiftDay(day:string,amount:number) {
  const d=new Date(day+'T00:00:00Z');
  d.setUTCDate(d.getUTCDate()+amount);
  const next=d.toISOString().slice(0,10);
  return validDay(next)?next:day;
}

export async function getDay(day:string,database=db):Promise<DayTask[]> {
  if(!validDay(day)) throw Error('Выберите дату.');
  return (await database.meta.get(dayKey(day)))?.value as DayTask[] ?? [];
}

type Change =
  | {type:'add';title:string;time:string}
  | {type:'edit';previous:DayTask;title:string;time:string;to:string}
  | {type:'delete';previous:DayTask}
  | {type:'check';id:string;done:boolean};

function fields({title,time}:{title:string;time:string}) {
  if(!title.trim() || title.length>500) throw Error('Введите дело длиной до 500 символов.');
  if(time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw Error('Проверьте время.');
  return {title:title.trim(),time};
}

async function store(day:string,tasks:DayTask[],database:VaultDB) {
  if(!tasks.length) return database.meta.delete(dayKey(day));
  await database.meta.put({key:dayKey(day),value:tasks});
}

export function changeDay(day:string,change:Change,database=db) {
  return database.transaction('rw',database.meta,async()=>{
    const tasks=await getDay(day,database);
    if(change.type==='add') {
      tasks.push({...fields(change),id:crypto.randomUUID(),done:false});
    } else {
      const id=change.type==='check'?change.id:change.previous.id;
      const task=tasks.find(t=>t.id===id);
      if(!task) throw Error('Дело уже удалено или перенесено.');
      if(change.type==='check') task.done=change.done;
      else {
        const {previous}=change;
        if(task.title!==previous.title || task.time!==previous.time ||
          (change.type==='delete' && task.done!==previous.done)) {
          throw Error('Дело изменилось в другой вкладке. Откройте его заново.');
        }
        if(change.type==='delete') tasks.splice(tasks.indexOf(task),1);
        else {
          Object.assign(task,fields(change));
          if(change.to!==day) {
            const target=await getDay(change.to,database);
            tasks.splice(tasks.indexOf(task),1);
            await store(change.to,[...target,task],database);
          }
        }
      }
    }
    await store(day,tasks,database);
  });
}
