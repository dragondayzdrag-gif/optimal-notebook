import type { Note } from '../../../packages/shared/src/index';
import { noteIdentity } from './notebook';

export const sources = ['library','local','notebook'] as const;
export type Source = typeof sources[number];
export const sourceNames = {library:'Агент и AutoLive',local:'MyLive',notebook:'Старый блокнот'};
export type HistoryNote = {
  id:string; title:string; text:string; updatedAt:number; createdAt:number;
  kind?:string; day?:string|null; folderId?:string|null; sourceKey?:string|null;
  path?:string; rawId?:string|null; archived?:boolean; done?:boolean; status?:string;
};
type OldReminder = {id:string; title:string; text:string; dueAt:number; done:boolean; status:string};
export type Snapshot = {
  status?:string; notes:HistoryNote[]; folders?:{id:string;name:string}[]; reminders?:OldReminder[];
};
export type Snapshots = Partial<Record<Source,Snapshot>>;
export type Version = {
  source:Source; title:string; text:string; body:string; path:string; time:number;
  kind:string; day?:string|null; archived?:boolean; done?:boolean; status?:string; index:string;
};
export type Group = {key:string; versions:Version[]; time:number};
export type HistoryRow = {group:Group; match:Version};
export type Row = Note | HistoryRow;
export const fold=(s:string)=>s.toLowerCase().replaceAll('ё','е');
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const rawKey=(id:string)=>'uuid:'+id.toLowerCase();

function version(source:Source,n:HistoryNote,path:string):Version {
  // Убираем служебный заголовок только из предпросмотра. В карточке доступен исходный текст.
  const body=source==='local' ? n.text.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\n---[ \t]*(?:\r?\n|$)/,'') : n.text;
  const title=n.title || 'Без названия';
  return {source,title,text:n.text,body,path,time:n.updatedAt || n.createdAt,kind:n.kind??'note',
    day:n.day,archived:n.archived,done:n.done,status:n.status,index:fold([title,path,n.day,n.text].join('\n'))};
}

export function buildHistory(snapshots:Snapshots) {
  const identities=new Map<string,string>();
  const groups=new Map<string,Group>();
  const folders=new Map(snapshots.library?.folders?.map(f=>[f.id,f.name]));
  function add(key:string,v:Version) {
    const group=groups.get(key);
    if(group) {
      group.versions.push(v);
      group.time=Math.max(group.time,v.time);
    } else groups.set(key,{key,versions:[v],time:v.time});
  }
  for(const source of ['local','notebook'] as const) {
    for(const n of snapshots[source]?.notes??[]) {
      const key=source+':'+n.id;
      const identity=n.rawId && uuid.test(n.rawId) ? rawKey(n.rawId) : key;
      identities.set(key,identity);
      add(identity,version(source,n,n.path??''));
    }
  }
  for(const r of snapshots.notebook?.reminders??[]) {
    add('r:'+r.id,version('notebook',{...r,createdAt:r.dueAt,updatedAt:r.dueAt,kind:'reminder'},''));
  }
  for(const n of snapshots.library?.notes??[]) {
    const key=n.sourceKey || 'library:'+n.id;
    add(identities.get(key)??key,version('library',n,folders.get(n.folderId??'')??''));
  }
  const notes:Group[]=[], reminders:Group[]=[];
  for(const group of groups.values()) {
    group.versions.sort((a,b)=>Number(b.source==='library')-Number(a.source==='library') || b.time-a.time);
    if(group.key.startsWith('r:') || group.versions[0].kind==='reminder') {
      const original=group.versions.find(v=>v.source==='notebook');
      if(original) group.time=original.time;
      reminders.push(group);
    } else notes.push(group);
  }
  notes.sort((a,b)=>b.time-a.time);
  reminders.sort((a,b)=>b.time-a.time);
  return {notes,reminders};
}

// Строки старого блокнота не являются Note и не могут попасть в редактор или очередь отправки.
export function browseRows(notes:Note[],groups:Group[],source:string,kind:string,needle:string):Row[] {
  const result:Row[]=[];
  const nativeIds=new Set<string>();
  if(source==='all'||source==='device') {
    for(const n of notes) {
      if(kind!=='all' && noteIdentity(n).kind!==kind) continue;
      if(needle && !fold(n.text).includes(needle)) continue;
      result.push(n);
      nativeIds.add(rawKey(n.id));
    }
  }
  if(source==='device') return result;
  for(const group of groups) {
    if(nativeIds.has(group.key)) continue;
    const match=group.versions.find(v=>
      (source==='all'||source===v.source) &&
      (kind==='all'||(v.kind==='idea'?'idea':'note')===kind) &&
      (!needle||v.index.includes(needle))
    );
    if(match) result.push({group,match});
  }
  if(notes.length && result.length>nativeIds.size) {
    const time=(row:Row)=>'group' in row?row.group.time:Date.parse(row.clientCreatedAt);
    result.sort((a,b)=>time(b)-time(a));
  }
  return result;
}

export function relatedVersions(groups:Group[],id:string) {
  return groups.find(group=>group.key===rawKey(id));
}
