import { afterEach, expect, it, vi } from 'vitest';
import { localHistoryRoutes } from '../apps/server/src/localHistory';
import { createApp } from '../apps/server/src/app';
import { SqliteStore } from '../packages/db/src/store';

const env = {VT_LOCAL_LAUNCH: '1', VT_NOTES_BRIDGE: '1', HOST: '127.0.0.1', PORT: '5189', NODE_ENV: 'development'};
const host = '127.0.0.1:5189';
const origin = 'http://' + host;
const base = origin + '/api/local-history/';
const headers = {host, 'X-VT-History': '1'};
const note = {id: 'A/1.md', title: 'Запись', text: '  # Запись\r\n🌍\n', createdAt: 123, updatedAt: 456};
const local = {...note, rawId: null, archived: false, status: '', path: note.id};
const remote = {...local, id: 'a', rawId: 'a', archived: true, status: 'ARCHIVED', path: ''};
const reminder = {id: 'r', title: 'Дело', text: 'Текст', noteId: 'a', dueAt: 789, done: true, status: 'DONE'};
const folder = {id: 'f', name: 'Папка'};
const library = {folders: [folder], notes: ['note', 'idea', 'daily', 'task', 'reply', 'reminder'].map((kind, i) => ({
  ...note, id: String(i), kind, folderId: i ? 'f' : null, day: i === 2 ? '2026-01-01' : null,
  sourceKey: i ? null : 'local:A/1.md', done: i === 3,
}))};
const empty = {notes: [], reminders: []};
const json = {'Content-Type': 'application/json'};

afterEach(() => { vi.restoreAllMocks(); });

it('включает маршруты только при явном локальном запуске без авторизации', () => {
  const read = vi.fn<typeof fetch>();
  for (const change of [
    {VT_LOCAL_LAUNCH: undefined}, {VT_LOCAL_LAUNCH: 'true'}, {VT_NOTES_BRIDGE: undefined}, {VT_NOTES_BRIDGE: '1 '},
    {HOST: undefined}, {HOST: '0.0.0.0'}, {HOST: 'localhost'}, {PORT: '5188'}, {PORT: undefined},
    {NODE_ENV: undefined}, {NODE_ENV: 'production'}, {NODE_ENV: 'test'}, {AUTH_REQUIRED: 'true'}, {AUTH_REQUIRED: '1'},
    {VERCEL: '1'}, {VERCEL_ENV: 'preview'}, {VERCEL_TARGET_ENV: 'production'},
  ]) expect(localHistoryRoutes({...env, ...change}, read)).toBeUndefined();
  expect(localHistoryRoutes({...env, AUTH_REQUIRED: 'false'}, read)).toBeDefined();
  expect(read).not.toHaveBeenCalled();
});

it('читает три фиксированных адреса, сохраняя исходный текст, папки, связи и частичный результат', async () => {
  const read = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({...empty, status: 'ok', message: 'скрыто', notes: [{...local, extra: true}]}))
    .mockResolvedValueOnce(Response.json({status: 'partial', message: 'скрыто', notes: [remote], reminders: [{...reminder, extra: true}]}))
    .mockResolvedValueOnce(Response.json({
      folders: [{...folder, extra: true}], notes: library.notes.map(n => ({...n, revision: 3})), extra: true,
    }));
  const app = localHistoryRoutes(env, read)!;
  for (const [i, source] of ['local', 'notebook', 'library'].entries()) {
    const response = await app.request(base + source, {headers: {
      ...headers, origin, 'Sec-Fetch-Site': 'same-origin', Authorization: 'Bearer sample', Cookie: 'sample=1',
    }});
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(response.headers.has('access-control-allow-origin')).toBe(false);
    const data = await response.json();
    expect(data).toEqual([
      {status: 'ok', message: expect.any(String), notes: [local], reminders: []},
      {status: 'partial', message: expect.any(String), notes: [remote], reminders: [reminder]},
      library,
    ][i]);
    expect(JSON.stringify(data)).not.toContain('скрыто');
    expect(read.mock.calls[i]).toEqual(['http://127.0.0.1:4388/api/' + source, {
      method: 'GET', headers: {'X-AutoLive': '1'}, credentials: 'omit', cache: 'no-store', redirect: 'error',
      signal: expect.any(AbortSignal),
    }]);
  }
  expect(read).toHaveBeenCalledTimes(3);
});

it('отклоняет чужие источники, методы, параметры и служебные действия до обращения к AutoLive Notes', async () => {
  const read = vi.fn<typeof fetch>();
  const store = new SqliteStore(':memory:');
  try {
    const api = createApp(store, {authRequired: false, origin});
    const app = localHistoryRoutes(env, read)!.mount('/', api.fetch, {replaceRequest: false});
    const url = base + 'local';
    for (const method of ['HEAD', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS']) {
      expect((await app.request(url, {method, headers})).status).toBe(405);
    }
    for (const path of ['local?q=1', 'local?', '%6cocal', 'local/', 'library/save', 'library/selection', 'unknown']) {
      expect((await app.request(base + path, {headers})).status).toBeGreaterThanOrEqual(400);
    }
    const invalidHeaders: Record<string, string>[] = [
      {host: 'localhost:5189'}, {host: '127.0.0.1:4388'}, {origin: 'null'}, {origin: 'http://127.0.0.1:4388'},
      {'Sec-Fetch-Site': 'same-site'}, {'Sec-Fetch-Site': 'cross-site'}, {'X-VT-History': '1, 1'},
      {'Content-Length': '1'}, {'Transfer-Encoding': 'chunked'},
    ];
    for (const invalid of invalidHeaders) {
      expect((await app.request(url, {headers: {...headers, ...invalid}})).status).toBe(403);
    }
    expect((await app.request(url, {headers: {host}})).status).toBe(403);
    expect((await app.request(url, {headers: {'X-VT-History': '1'}})).status).toBe(403);
    expect((await app.request(url, {headers}, {incoming: {url}})).status).toBe(403);
    expect((await app.request(url.replace(host, 'localhost:5189'), {headers})).status).toBe(403);
    expect(read).not.toHaveBeenCalled();
    expect(await (await app.request(origin + '/api/health')).json()).toMatchObject({ok: true, authRequired: false});
  } finally { store.close(); }
});

it('не раскрывает ошибки чтения и отбрасывает забракованный снимок целиком', async () => {
  const read = vi.fn<typeof fetch>();
  const app = localHistoryRoutes(env, read)!;
  const request = () => app.request(base + 'local', {headers});
  const hidden = 'private-test-detail';
  for (const status of ['error', 'unconfigured']) {
    read.mockResolvedValueOnce(Response.json({...empty, status, message: hidden}));
    const response = await request();
    const data = await response.json();
    expect(data).toEqual({...empty, status, message: expect.any(String)});
    expect(JSON.stringify(data)).not.toContain(hidden);
  }
  read.mockRejectedValueOnce(new Error(hidden))
    .mockResolvedValueOnce(Response.json({error: hidden}, {status: 503}))
    .mockResolvedValueOnce(Response.redirect('https://example.invalid/'))
    .mockResolvedValueOnce(new Response(hidden, {headers: json}))
    .mockResolvedValueOnce(new Response(new Uint8Array([0xff]), {headers: json}))
    .mockResolvedValueOnce(Response.json({...empty, status: hidden}))
    .mockResolvedValueOnce(Response.json({status: 'ok', notes: [local, {text: hidden}], reminders: []}));
  for (let i = 0; i < 7; i++) {
    const response = await request();
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({error: 'Не удалось прочитать данные AutoLive Notes.'});
  }
});

it('ограничивает время чтения каждого источника и допускает повтор после отказа', async () => {
  const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
  const read = vi.fn<typeof fetch>().mockImplementation(async (_, init) => {
    init?.signal?.throwIfAborted();
    return Response.json(library);
  });
  const app = localHistoryRoutes(env, read)!;
  for (const source of ['local', 'notebook', 'library']) {
    expect((await app.request(base + source, {headers})).status).toBe(504);
  }
  expect(timer.mock.calls).toEqual([[15_000], [30_000], [15_000]]);
  timer.mockRestore();
  expect((await app.request(base + 'library', {headers})).status).toBe(200);
});

it('не обрезает библиотеку после 5 000 строк и замечает ошибку в последней строке', async () => {
  const notes = Array.from({length: 5_001}, (_, i) => ({...library.notes[1], id: String(i)}));
  const read = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({notes, folders: [folder]}))
    .mockResolvedValueOnce(Response.json({notes: [...notes, null], folders: [folder]}));
  const app = localHistoryRoutes(env, read)!;
  const request = () => app.request(base + 'library', {headers});
  const data = await (await request()).json();
  expect(data.notes).toHaveLength(5_001);
  expect(data.notes.at(-1)).toEqual(notes.at(-1));
  expect((await request()).status).toBe(502);
});

it('объединяет параллельные чтения и байты ответа только для того же источника и только до завершения', async () => {
  const read = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({...empty, status: 'ok', notes: [{...local, text: 'x'.repeat(1024 * 1024)}]}))
    .mockResolvedValueOnce(Response.json(library))
    .mockResolvedValueOnce(Response.json({...empty, status: 'ok'}));
  const app = localHistoryRoutes(env, read)!;
  const request = (source = 'local') => app.request(base + source, {headers});
  const responses = await Promise.all([...Array.from({length: 8}, () => request()), request('library')]);
  expect(read).toHaveBeenCalledTimes(2);
  expect(await responses.pop()!.json()).toEqual(library);
  const chunks = await Promise.all(responses.map(async r => (await r.body!.getReader().read()).value));
  expect(chunks[0]!.byteLength).toBeGreaterThan(1024 * 1024);
  expect(chunks.every(value => value === chunks[0])).toBe(true);
  expect(await (await request()).json()).toMatchObject({...empty, status: 'ok'});
  expect(read).toHaveBeenCalledTimes(3);
});

it('проверяет 64 МиБ по заголовку и потоку, отклоняет лишний байт и сохраняет многобайтовый текст на границе', async () => {
  const limit = 64 * 1024 * 1024;
  const payload = new TextEncoder().encode(JSON.stringify({...empty, status: 'ok', notes: [local]}));
  const split = payload.indexOf(0xf0) + 1;
  const block = new Uint8Array(1024 * 1024).fill(32);
  const stream = (extra: number) => new ReadableStream<Uint8Array>({start(controller) {
    controller.enqueue(payload.subarray(0, split));
    controller.enqueue(payload.subarray(split));
    for (let i = 0; i < 63; i++) controller.enqueue(block);
    controller.enqueue(block.subarray(payload.length - extra));
    controller.close();
  }});
  const cancel = vi.fn();
  const read = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(new ReadableStream({cancel}), {headers: {...json, 'Content-Length': String(limit + 1)}}))
    .mockResolvedValueOnce(new Response(stream(1), {headers: json}))
    .mockResolvedValueOnce(new Response(stream(0), {headers: json}));
  const app = localHistoryRoutes(env, read)!;
  const request = () => app.request(base + 'local', {headers});
  for (let i = 0; i < 2; i++) {
    const response = await request();
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({error: 'Снимок AutoLive Notes превышает 64 МиБ.'});
  }
  expect(cancel).toHaveBeenCalledOnce();
  expect(await (await request()).json()).toMatchObject({status: 'ok', notes: [local]});
});
