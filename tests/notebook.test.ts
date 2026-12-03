import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { createHash, randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { createApp } from '../apps/server/src/app';
import { createEntry, exportData, reviseNote, VaultDB } from '../apps/web/src/db';
import { prepareFiles } from '../apps/web/src/fileData';
import { getFileBlob } from '../apps/web/src/fileSync';
import { currentNotes, noteIdentity } from '../apps/web/src/notebook';
import { syncNow } from '../apps/web/src/sync';
import { SqliteStore } from '../packages/db/src/store';
import type { NoteInput } from '../packages/shared/src/index';

const stores: SqliteStore[] = [];
const databases: VaultDB[] = [];
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
afterEach(async () => {
  for (const database of databases.splice(0)) await database.delete();
  for (const store of stores.splice(0)) store.close();
});

function openNotebook(name = 'vt-notebook-' + randomUUID()) {
  const database = new VaultDB(name);
  databases.push(database);
  return database;
}

function server() {
  const store = new SqliteStore(':memory:');
  stores.push(store);
  const app = createApp(store, {authRequired: false, origin: 'http://localhost'});
  const fetcher: typeof fetch = async (input, init) => app.request('http://localhost' + String(input), init);
  return {store, fetcher};
}

it('upgrades an offline IndexedDB v1 idea and its queue without changing the exact RAW', async () => {
  const name = 'vt-notebook-' + randomUUID();
  const original = openNotebook(name);
  const legacy = new Dexie(name);
  const deviceId = randomUUID();
  const input: NoteInput = {id: randomUUID(), deviceId, source: 'vault-terminal-web',
    clientCreatedAt: '2026-09-06T10:00:00Z', contentType: 'text/plain', text: '  RAW\r\nЧерновик 🐝\n\n'};
  legacy.version(1).stores({notes: 'id,clientCreatedAt,status', queue: '++seq,&operationId,entityId,nextAttemptAt',
    reminders: 'id,remindAt,status', settings: 'id', meta: 'key'});
  try {
    await legacy.table('notes').add({...input, status: 'LOCAL_PENDING'});
    await legacy.table('queue').add({operationId: input.id, entityType: 'note', entityId: input.id, payload: input,
      attempts: 0, nextAttemptAt: 0});
  } finally { legacy.close(); }
  const {store, fetcher} = server();
  await original.open();
  expect(noteIdentity((await original.notes.get(input.id))!).kind).toBe('idea');
  expect(await original.attachments.count()).toBe(0);
  await syncNow(original, fetcher, true);
  expect(await original.queue.count()).toBe(0);
  expect(store.getNote(input.id)).toMatchObject(input);
  const fresh = openNotebook();
  await syncNow(fresh, fetcher, true);
  expect((await exportData(fresh)).notes).toEqual([{...store.getNote(input.id), archived: undefined}]);
});

it('retains the root, competing edit branches and independent ideas after offline sync', async () => {
  const {store, fetcher} = server();
  const first = openNotebook();
  const second = openNotebook();
  const reader = openNotebook();
  const id = randomUUID();
  await createEntry('Первая версия\n  \r\n', 'Тест истории', 'notebook:note', id, [], first);
  const idea = randomUUID();
  await createEntry('Независимая идея', 'Тест истории', 'notebook:idea', idea, [], first);
  await syncNow(first, fetcher, true);
  await syncNow(second, fetcher, true);
  const root = (await first.notes.get(id))!;
  const branchA = await reviseNote(root, 'Тест истории', 'Редакция на первом устройстве', [], first);
  const branchB = await reviseNote((await second.notes.get(id))!, 'Тест истории', 'Редакция на втором устройстве', [], second);
  expect(branchA).not.toBe(branchB);
  expect(store.getNote(branchA)).toBeUndefined();
  expect(store.getNote(branchB)).toBeUndefined();
  await syncNow(first, fetcher, true);
  await syncNow(second, fetcher, true);
  await syncNow(reader, fetcher, true);
  expect(store.listNotes()).toHaveLength(4);
  expect(store.getNote(id)?.text).toBe('# Тест истории\n\nПервая версия\n  \r\n');
  const entries = await reader.notes.toArray();
  const notes = entries.filter(entry => noteIdentity(entry).kind === 'note');
  expect(notes.map(note => note.id).sort()).toEqual([id, branchA, branchB].sort());
  expect(currentNotes(notes).map(note => note.id).sort()).toEqual([branchA, branchB].sort());
  for (const branch of currentNotes(notes)) expect(noteIdentity(branch)).toMatchObject({rootId: id, parentId: id});
  expect(entries.filter(entry => noteIdentity(entry).kind === 'idea').map(entry => entry.id)).toEqual([idea]);
});

it('resumes a file after browser storage reopens and repairs missing server parts before device download', async () => {
  const {store, fetcher} = server();
  const database = openNotebook();
  const reader = openNotebook();
  const targetId = randomUUID();
  const bytes = Buffer.alloc(2 * 256 * 1024 + 19, 0x9a);
  bytes.writeUInt32BE(0x10203040, 256 * 1024);
  const files = await prepareFiles([new File([new Uint8Array(bytes)], 'Оригинал.bin')], 'note', targetId);
  const file = files[0].manifest;
  await createEntry('Запись с вложением', '', 'notebook:note', targetId, files, database);

  const attempted: number[] = [];
  let interrupted = false;
  const drop: typeof fetch = async (input, init) => {
    const response = await fetcher(input, init);
    if (init?.method === 'PUT' && String(input).includes('/chunks/1') && !interrupted) {
      interrupted = true;
      throw new TypeError('Connection dropped after the server retained the part');
    }
    return response;
  };
  await syncNow(database, drop, true);
  expect(interrupted).toBe(true);
  expect(await database.attachments.get(file.id)).toMatchObject({transfer: 'pending', uploadedChunks: 1});
  expect(store.listAttachments(0).attachments).toEqual([]);
  expect((await exportData(database)).attachments[0]).toMatchObject({contentAvailable: true, sha256: digest(bytes)});
  database.close();
  await database.open();
  store.db.prepare('DELETE FROM attachment_parts WHERE attachment_id=? AND part_index=0').run(file.id);
  const trace: typeof fetch = async (input, init) => {
    const index = /\/chunks\/(\d+)$/.exec(String(input));
    if (init?.method === 'PUT' && index) attempted.push(Number(index[1]));
    return fetcher(input, init);
  };
  await syncNow(database, trace, true);
  expect(attempted).toEqual([1, 2, 0]);
  expect(await database.attachments.get(file.id)).toMatchObject({transfer: 'synced', uploadedChunks: 3});
  expect(store.listAttachments(0).attachments).toMatchObject([file]);
  await syncNow(reader, fetcher, true);
  const remote = (await reader.attachments.get(file.id))!;
  expect(remote.transfer).toBe('remote');
  expect(await reader.fileBlobs.get(file.id)).toBeUndefined();
  expect(digest(new Uint8Array(await (await getFileBlob(remote, reader, fetcher)).arrayBuffer()))).toBe(digest(bytes));
  expect(await reader.attachments.get(file.id)).toMatchObject({transfer: 'synced'});
});
