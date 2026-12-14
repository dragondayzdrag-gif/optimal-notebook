import { describe,expect,it } from 'vitest';
import { browseRows,buildHistory,fold,relatedVersions,type HistoryNote } from '../apps/web/src/history';
import type { Note } from '../packages/shared/src/index';

const rawId='01234567-89ab-4cde-8abc-0123456789ab';
function note(id:string,text:string,extra:Partial<HistoryNote>={}):HistoryNote {
  return {id,title:'Заметка',createdAt:100,updatedAt:100,text,...extra};
}

describe('Записи старого блокнота',()=>{
  it('сохраняет версии, исходный Markdown и связи копий с разными источниками',()=>{
    const raw='---\nkey: старое\n---\nФрагмент';
    const {notes}=buildHistory({
      local:{notes:[note('a.md',raw,{rawId,path:'Дела/a.md'}),note('b.md','Ещё',{rawId})]},
      notebook:{notes:[note(rawId,'На сервере',{rawId:rawId.toUpperCase()})]},
      library:{notes:[note('copy','Исправлено',{sourceKey:'local:a.md',folderId:'f'})],folders:[{id:'f',name:'Работа'}]},
    });
    expect(notes).toHaveLength(1);
    expect(notes[0].versions).toHaveLength(4);
    expect(notes[0].versions[0].path).toBe('Работа');
    expect(notes[0].versions.find(v=>v.text===raw)?.body).toBe('Фрагмент');
    expect(browseRows([],notes,'all','all',fold('ЕЩЕ'))).toMatchObject([{match:{text:'Ещё'}}]);
    expect(browseRows([],notes,'library','all','сервере')).toEqual([]);
    expect(browseRows([],notes,'local','all','дела')).toHaveLength(1);
    expect(browseRows([],notes,'local','all','старое')).toHaveLength(1);
  });

  it('не объединяет разные источники по локальному id или заголовку, оставляет копию без оригинала',()=>{
    const same=note('same','Текст');
    const {notes}=buildHistory({local:{notes:[same]},notebook:{notes:[same]},library:{notes:[
      same,note('copy','Текст',{sourceKey:'notebook:missing'}),note('daily','День',{day:'2026-01-03',kind:'daily'}),
    ]}});
    expect(notes).toHaveLength(5);
    expect(browseRows([],notes,'library','all','2026-01-03')).toHaveLength(1);
    expect(browseRows([],notes,'notebook','all','')).toHaveLength(1);
  });

  it('показывает совпавший RAW один раз и находит отличающийся текст другой версии',()=>{
    const {notes}=buildHistory({notebook:{notes:[note(rawId,'Парус',{rawId})]}});
    const device={id:rawId,source:'notebook:note',text:'Море',clientCreatedAt:'2026-01-02T10:00:00Z'} as Note;
    expect(browseRows([device],notes,'all','all','')).toEqual([device]);
    expect(relatedVersions(notes,rawId)?.versions[0].text).toBe('Парус');
    expect(browseRows([device],notes,'all','note','парус')).toMatchObject([{match:{text:'Парус'}}]);
    expect(browseRows([device],notes,'device','all','парус')).toEqual([]);
    expect(browseRows([device],notes,'notebook','note','')).toHaveLength(1);
  });

  it('отделяет напоминания, включая копии, и сохраняет исходный срок',()=>{
    const {notes,reminders}=buildHistory({
      notebook:{notes:[note('x','Текст')],reminders:[{id:'x',dueAt:200,text:'Встреча',title:'Пора',status:'DONE',done:true}]},
      library:{notes:[note('c','Изменено',{kind:'reminder',updatedAt:999,sourceKey:'r:x'})]},
    });
    expect(notes).toHaveLength(1);
    expect(reminders).toHaveLength(1);
    expect(reminders[0].time).toBe(200);
    expect(reminders[0].versions.find(v=>v.source==='notebook')?.status).toBe('DONE');
  });
});
