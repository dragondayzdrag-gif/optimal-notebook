import 'fake-indexeddb/auto';
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createEntry, db, reviseNote } from '../apps/web/src/db';
import {
  createFolder, deleteFolder, emptyFolders, folderKey, moveToFolder, renameFolder, seedFolders, type FolderState,
} from '../apps/web/src/folders';
import { browseRows, buildHistory } from '../apps/web/src/history';

const hash = (key: string) => createHash('sha256').update(key).digest('hex');
const [a,b,c,d] = ['a','b','c','d'].map(hash);
const initial: FolderState = {
  folders: [{id:'study', name:'Учёба'}, {id:'work', name:'Работа'}],
  assignments: {[a]:'study', [b]:'work', [c]:'study', [d]:'work'},
};
async function state() {
  return (await db.meta.get('folders:v1'))!.value as FolderState;
}

beforeEach(async () => { await db.open(); });
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete();
});

it('связывает версии и копию по корню, не записывает в метаданные текст и путь источника', async () => {
  const root = randomUUID();
  await createEntry('Тестовый текст', '', 'notebook:note', root, []);
  const original = (await db.notes.get(root))!;
  const id = await createFolder('Пример', [folderKey(original)]);
  const revision = (await db.notes.get(await reviseNote(original, '', 'Правка')))!;
  const expected = hash('uuid:' + root);
  expect(folderKey({...revision, source:revision.source.toUpperCase()})).toBe(expected);
  expect((await state()).assignments[folderKey(revision)]).toBe(id);

  const note = {id:'обзор.md', title:'Заголовок', text:'Тестовый текст', createdAt:1, updatedAt:1};
  const {notes} = buildHistory({
    local:{notes:[note]}, notebook:{notes:[{...note, rawId:root.toUpperCase()}]},
  });
  const rows = browseRows([], notes, 'all', 'all', '');
  const local = hash('local:обзор.md');
  expect(rows.map(folderKey)).toEqual([local, expected]);
  await moveToFolder(rows.map(folderKey), id);
  expect(await state()).toEqual({folders:[{id,name:'Пример'}], assignments:{[local]:id, [expected]:id}});
  expect(JSON.stringify(await db.meta.toArray())).not.toMatch(/обзор|Заголовок|Тестовый текст/);
  notes[0].key = 'local:другой.md';
  expect(folderKey(rows[0])).toBe(hash(notes[0].key));
  original.id = randomUUID();
  expect(folderKey(original)).toBe(hash('uuid:' + original.id));
});

it('перемещает выборку, переименовывает и удаляет папку без изменений оригиналов и очереди', async () => {
  await createEntry('  Исходник\r\n', '', 'notebook:idea', randomUUID(), []);
  const notes = await db.notes.toArray(), queue = await db.queue.toArray();
  const key = folderKey(notes[0]);
  await db.meta.put({key:'lastSync', value:123});
  const first = await createFolder('  Важные   дела ', [key, a]);
  const second = await createFolder('Черновики');
  await moveToFolder([key,b,c,b], second);
  await moveToFolder([c], null);
  await renameFolder(second, 'Проекты');
  db.close();
  await db.open();
  expect(await state()).toEqual({
    folders:[{id:first,name:'Важные дела'}, {id:second,name:'Проекты'}],
    assignments:{[key]:second, [a]:first, [b]:second},
  });
  await deleteFolder(second);
  expect(await state()).toEqual({folders:[{id:first,name:'Важные дела'}], assignments:{[a]:first}});
  expect(await db.notes.toArray()).toEqual(notes);
  expect(await db.queue.toArray()).toEqual(queue);
  expect((await db.meta.get('lastSync'))?.value).toBe(123);
  expect(emptyFolders).toEqual({folders:[],assignments:{}});
});

it('отклоняет недопустимые и совпадающие имена, устаревшие назначения и ошибку внутри выборки целиком', async () => {
  const first = await createFolder('Учёба', [a]);
  const second = await createFolder('я'.repeat(80));
  const before = await db.meta.toArray();
  for (const name of ['', '  ', '\u200b', 'А\nБ', 'А\0Б', 'я'.repeat(81), 'Все папки', 'Без\u00a0ПАПКИ', ' уче\u0308ба ']) {
    await expect(createFolder(name)).rejects.toThrow();
  }
  await expect(renameFolder(second, 'УЧЁБА')).rejects.toThrow();
  await expect(renameFolder('missing', 'Другая')).rejects.toThrow();
  await expect(deleteFolder('missing')).rejects.toThrow();
  await expect(moveToFolder([a], 'missing')).rejects.toThrow();
  await expect(createFolder('Новая', [a,'__proto__'])).rejects.toThrow();
  await expect(moveToFolder([a, 'g'.repeat(64)], second)).rejects.toThrow();
  await expect(moveToFolder([a,b.slice(1)], null)).rejects.toThrow();
  expect(await db.meta.toArray()).toEqual(before);
  await renameFolder(first, 'УЧЁБА');
  expect((await state()).folders[0].name).toBe('УЧЁБА');
});

it('сериализует одновременные правки и допускает только одну из двух одноимённых папок', async () => {
  const [first, second] = await Promise.all([createFolder('Дом'), createFolder('Дела')]);
  await Promise.all([moveToFolder([a], first), moveToFolder([b], second), renameFolder(first, 'Семья')]);
  const results = await Promise.allSettled([createFolder('Планы'), createFolder('планы')]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  const saved = await state();
  expect(saved.assignments).toEqual({[a]:first,[b]:second});
  expect(saved.folders).toHaveLength(3);
  expect(saved.folders).toContainEqual({id:first,name:'Семья'});
});

it('применяет раскладку однократно, сохраняя перемещения и снятие папки до её получения', async () => {
  await seedFolders(emptyFolders);
  expect(await db.meta.count()).toBe(0);
  const manual = await createFolder('работа', [a,b]);
  await moveToFolder([b], null);
  const removed = await createFolder('Старая', [c,d]);
  await deleteFolder(removed);
  await moveToFolder([d], manual);
  expect((await db.meta.get('folders:unassigned:v1'))?.value).toEqual([b,c]);
  await Promise.all([seedFolders(initial), seedFolders(initial)]);
  expect(await state()).toEqual({
    folders:[{id:manual,name:'работа'}, {id:'study',name:'Учёба'}],
    assignments:{[a]:manual, [d]:manual},
  });
  expect(await db.meta.count()).toBe(2);
  await deleteFolder(manual);
  await deleteFolder('study');
  db.close();
  await db.open();
  await seedFolders(initial);
  expect(await state()).toEqual(emptyFolders);
});

it('различает совпадение ID и совпадение названия при объединении раскладки', async () => {
  const manual = await createFolder('работа');
  await seedFolders({folders:[{id:manual,name:'Учёба'}, {id:'work',name:'Работа'}],
    assignments:{[a]:manual,[b]:'work'}});
  const saved = await state();
  expect(saved.folders).toHaveLength(2);
  expect(saved.folders[1].id).not.toBe(manual);
  expect(saved.assignments).toEqual({[a]:saved.folders[1].id, [b]:manual});
});

it('отклоняет повреждённую раскладку без отметки и не затирает повреждённые сохранённые данные', async () => {
  const folder = initial.folders[0];
  for (const seed of [
    {folders:[{...folder, id:'none'}], assignments:{}},
    {folders:[{...folder, id:'__proto__'}], assignments:{}},
    {folders:[folder, {...folder, name:'Дубль ID'}], assignments:{}},
    {folders:[folder, {...folder, id:'other'}], assignments:{}},
    {folders:[folder], assignments:{[a]:'missing'}},
    {folders:[folder], assignments:{'local:пример.md':'study'}},
    {folders:[], assignments:{[b]:'study'}},
  ]) await expect(seedFolders(seed)).rejects.toThrow();
  expect(await db.meta.count()).toBe(0);
  const broken = {key:'folders:v1',value:{folders:[],assignments:{[a]:'lost'}}};
  await db.meta.put(broken);
  await expect(createFolder('Новая')).rejects.toThrow();
  await expect(seedFolders(initial)).rejects.toThrow();
  expect(await db.meta.toArray()).toEqual([broken]);
});

it('при отказе отметки откатывает раскладку и сохраняет исключения для повторной попытки', async () => {
  await moveToFolder([a], null);
  const before = await db.meta.toArray();
  function fail(key: string) {
    if (key === 'folders:seeded:v1') throw new Error('Сбой записи');
  }
  db.meta.hook('creating', fail);
  try {
    await expect(seedFolders(initial)).rejects.toThrow('Сбой записи');
  } finally {
    db.meta.hook.creating.unsubscribe(fail);
  }
  db.close();
  await db.open();
  expect(await db.meta.toArray()).toEqual(before);
  await seedFolders(initial);
  expect((await state()).assignments).toEqual({[b]:'work', [c]:'study', [d]:'work'});
  const put = vi.spyOn(db.meta, 'put');
  await seedFolders(initial);
  await moveToFolder([c], 'study');
  expect(put).not.toHaveBeenCalled();
});

it('переносит все 3 000 записей одной записью, включая выбор за первой страницей', async () => {
  const keys = Array.from({length:3000}, (_,i) => hash('local:' + i));
  const id = await createFolder('Большая папка');
  const put = vi.spyOn(db.meta, 'put');
  await moveToFolder(keys, id);
  expect(put).toHaveBeenCalledTimes(1);
  await moveToFolder([keys.at(-1)!], null);
  db.close();
  await db.open();
  const saved = await state();
  expect(Object.keys(saved.assignments)).toHaveLength(2999);
  expect(saved.assignments[keys[0]]).toBe(id);
  expect(saved.assignments[keys.at(-2)!]).toBe(id);
  expect(saved.assignments[keys.at(-1)!]).toBeUndefined();
  expect(await db.notes.count()).toBe(0);
  expect(await db.queue.count()).toBe(0);
});
