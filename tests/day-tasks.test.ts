import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { VaultDB, exportData } from '../apps/web/src/db';
import { changeDay, getDay, shiftDay, validDay } from '../apps/web/src/dayTasks';

const db=new VaultDB('day-tasks');
const day='2028-02-29',next='2028-03-01';
const add={type:'add' as const,title:' Зайти в библиотеку ',time:'09:45'};
beforeEach(async()=>{await db.open();});
afterEach(async()=>{vi.restoreAllMocks();await db.delete();});

it('переходит через конец месяца, года и день перевода часов без смещения даты',()=>{
  expect(shiftDay(day,1)).toBe(next);
  expect(shiftDay('2027-01-01',-1)).toBe('2026-12-31');
  expect(shiftDay('2026-03-29',1)).toBe('2026-03-30');
  expect(shiftDay('0001-01-01',-1)).toBe('0001-01-01');
  expect(shiftDay('9999-12-31',1)).toBe('9999-12-31');
  for(const value of ['2026-02-29','2026-13-01','2026-1-2','0000-01-01',''])expect(validDay(value)).toBe(false);
});

it('не записывает пустые дела или ошибочную дату и время',async()=>{
  for(const change of [{title:' '},{title:'а'.repeat(501)},{time:'24:00'},{time:'8:04'}])
    await expect(changeDay(day,{...add,...change},db)).rejects.toThrow();
  await expect(changeDay('2026-02-30',add,db)).rejects.toThrow();
  expect(await db.meta.count()).toBe(0);
});

it('обновляет разные дела в двух вкладках и отклоняет устаревшие правки',async()=>{
  const other=new VaultDB(db.name);
  try {
    await Promise.all([changeDay(day,add,db),changeDay(day,{...add,title:'Сдать книги'},other)]);
    const [a,b]=await getDay(day,db);
    expect(a.id).not.toBe(b.id);
    await changeDay(day,{type:'check',id:a.id,done:true},other);
    await expect(changeDay(day,{type:'delete',previous:a},db)).rejects.toThrow('изменилось');
    await changeDay(day,{type:'edit',previous:a,title:'Взять учебник',time:'',to:day},db);
    await expect(changeDay(day,{type:'edit',previous:a,title:'Старое',time:'',to:next},other)).rejects.toThrow('изменилось');
    expect(await getDay(day,db)).toEqual([{...a,title:'Взять учебник',time:'',done:true},b]);
    expect(await getDay(next,db)).toEqual([]);
  } finally { other.close(); }
});

it('откатывает обе даты при обрыве переноса и сохраняет единственную копию при повторе',async()=>{
  await changeDay(day,add,db);
  const [previous]=await getDay(day,db);
  const edit={type:'edit' as const,previous,title:'Взять учебник',time:'',to:next};
  vi.spyOn(db.meta,'delete').mockRejectedValueOnce(Error('Сбой'));
  await expect(changeDay(day,edit,db)).rejects.toThrow('Сбой');
  expect(await getDay(day,db)).toEqual([previous]);
  expect(await getDay(next,db)).toEqual([]);
  await changeDay(day,edit,db);
  await expect(changeDay(day,edit,db)).rejects.toThrow('перенесено');
  expect(await getDay(day,db)).toEqual([]);
  expect(await getDay(next,db)).toEqual([{...previous,title:edit.title,time:''}]);
});

it('включает локальные планы и папки в явный экспорт, не добавляет их в очередь и сигналы',async()=>{
  await changeDay(day,add,db);
  const folders={folders:[{id:'one',name:'Дела'}],assignments:{}};
  await db.meta.bulkPut([{key:'folders:v1',value:folders},{key:'syncError',value:'Служебное значение'}]);
  db.close();await db.open();
  const data=await exportData(db);
  expect(data).toMatchObject({folders,notes:[],queue:[],reminders:[],dayPlans:[{day,tasks:[{title:add.title.trim(),done:false}]}]});
  expect(JSON.stringify(data)).not.toContain('Служебное значение');
});
