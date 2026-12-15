import { Hono } from 'hono';
import { z } from 'zod';
import { open } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';

const host = '127.0.0.1:5189';
const origin = 'http://' + host;
const sources = ['local', 'notebook', 'library'] as const;
type Source = typeof sources[number];
const maxBytes = 64 * 1024 * 1024;
const folderLayout = z.strictObject({
  folders: z.array(z.strictObject({id:z.uuid(),name:z.string().min(1).max(80)})).max(500),
  assignments: z.record(z.string().regex(/^[0-9a-f]{64}$/),z.uuid()),
});

// Сохранённое распределение содержит только названия папок и хеши ключей.
// Файл фиксирован рядом с локальной БД, путь из запроса не принимается.
async function initialFolders(database:string|undefined) {
  if(!database || !isAbsolute(database)) return null;
  const file=await open(join(dirname(database),'initial-folders.json'),'r').catch(error=>{
    if(error.code==='ENOENT') return null;
    throw error;
  });
  if(!file) return null;
  try {
    const info=await file.stat();
    if(!info.isFile() || info.size>4*1024*1024) throw Error();
    return folderLayout.parse(JSON.parse(await file.readFile('utf8')));
  } finally { await file.close(); }
}
type Result = Uint8Array | 'tooLarge' | 'timeout' | 'unavailable';

// Повреждённый снимок отклоняется целиком после первой ошибки.
// Не накапливаем описания ошибок для каждой строки большого массива.
function rows<T>(schema: z.ZodType<T>) {
  return z.custom<unknown[]>(Array.isArray).transform(items => items.map(item => schema.parse(item)));
}

// Пропускаем только поля просмотра. В частности, не выдаём сообщения сервиса
// и служебные поля для записи в библиотеку.
const entry = {id: z.string(), title: z.string(), text: z.string()};
const note = {...entry, createdAt: z.int(), updatedAt: z.int()};
const library = z.object({
  folders: rows(z.object({id: z.string(), name: z.string()})),
  notes: rows(z.object({
    ...note, kind: z.enum(['note', 'idea', 'daily', 'task', 'reply', 'reminder']),
    day: z.string().nullable(), folderId: z.string().nullable(), sourceKey: z.string().nullable(), done: z.boolean(),
  })),
});
const messages = {
  ok: 'Данные загружены.',
  partial: 'AutoLive Notes вернул только часть записей.',
  unconfigured: 'Источник не настроен в AutoLive Notes.',
  error: 'AutoLive Notes не смог прочитать источник.',
};
const snapshot = z.object({
  status: z.enum(['ok', 'partial', 'unconfigured', 'error']),
  notes: rows(z.object({
    ...note, rawId: z.string().nullable(), path: z.string(), archived: z.boolean(), status: z.string(),
  })),
  reminders: rows(z.object({
    ...entry, dueAt: z.int(), done: z.boolean(), status: z.string(), noteId: z.string().nullable(),
  })),
}).transform(data => ({...data, message: messages[data.status]}));

async function readSource(source: Source, read: typeof fetch): Promise<Result> {
  // Блокнот последовательно читает состояние, записи и напоминания (по 8 с).
  const signal = AbortSignal.timeout(source === 'notebook' ? 30_000 : 15_000);
  try {
    const response = await read('http://127.0.0.1:4388/api/' + source, {
      method: 'GET', headers: {'X-AutoLive': '1'}, redirect: 'error', cache: 'no-store', credentials: 'omit', signal,
    });
    if (!response.body) return 'unavailable';
    const reader = response.body.getReader();
    try {
      if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
        return 'unavailable';
      }
      if (Number(response.headers.get('content-length')) > maxBytes) return 'tooLarge';
      const decoder = new TextDecoder('utf-8', {fatal: true});
      let size = 0;
      let text = '';
      for (;;) {
        const {value, done} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) return 'tooLarge';
        text += decoder.decode(value, {stream: true});
      }
      const schema = source === 'library' ? library : snapshot;
      const data = schema.parse(JSON.parse(text + decoder.decode()));
      return new TextEncoder().encode(JSON.stringify(data));
    } finally {
      void reader.cancel().catch(() => {});
    }
  } catch {
    return signal.aborted ? 'timeout' : 'unavailable';
  }
}

export function localHistoryRoutes(env: NodeJS.ProcessEnv, read: typeof fetch = fetch) {
  if (env.VT_LOCAL_LAUNCH !== '1' || env.VT_NOTES_BRIDGE !== '1' ||
      env.HOST !== '127.0.0.1' || env.PORT !== '5189' || env.NODE_ENV !== 'development' ||
      (env.AUTH_REQUIRED !== undefined && env.AUTH_REQUIRED !== 'false') ||
      env.VERCEL !== undefined || env.VERCEL_ENV !== undefined || env.VERCEL_TARGET_ENV !== undefined) return;

  const app = new Hono<{Bindings: {incoming?: {url?: string}}}>();
  const pending = new Map<Source, Promise<Result>>();
  for (const source of [...sources,'folders'] as const) {
    const path = '/api/local-history/' + source;
    app.all(path, async c => {
      c.header('Cache-Control', 'no-store');
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Cross-Origin-Resource-Policy', 'same-origin');
      // Hono также сопоставляет HEAD с GET. Проверяем исходный метод и точный URL.
      if (c.req.method !== 'GET') return c.json({error: 'Разрешено только чтение.'}, 405, {Allow: 'GET'});
      const headers = c.req.raw.headers;
      if (c.req.url !== origin + path || (c.env?.incoming && c.env.incoming.url !== path) ||
          headers.get('host') !== host || headers.get('x-vt-history') !== '1' ||
          (headers.has('origin') && headers.get('origin') !== origin) ||
          (headers.has('sec-fetch-site') && headers.get('sec-fetch-site') !== 'same-origin') ||
          headers.has('transfer-encoding') || (headers.get('content-length') ?? '0') !== '0') {
        return c.json({error: 'Недопустимый запрос локальной истории.'}, 403);
      }

      if(source==='folders') {
        try {
          const layout=await initialFolders(env.DATABASE_PATH);
          return layout ? c.json(layout) : c.body(null,204);
        } catch { return c.json({error:'Не удалось прочитать начальное распределение.'},500); }
      }
      let request = pending.get(source);
      if (!request) {
        request = readSource(source, read).finally(() => pending.delete(source));
        pending.set(source, request);
      }
      const result = await request;
      if (result === 'tooLarge') return c.json({error: 'Снимок AutoLive Notes превышает 64 МиБ.'}, 413);
      if (result === 'timeout') return c.json({error: 'Время ожидания AutoLive Notes истекло.'}, 504);
      if (result === 'unavailable') return c.json({error: 'Не удалось прочитать данные AutoLive Notes.'}, 502);
      // Один набор байтов для всех одновременных читателей, отдельные потоки без копирования.
      const body = new ReadableStream({start(controller) {
        controller.enqueue(result);
        controller.close();
      }});
      return c.body(body, 200, {'Content-Type': 'application/json; charset=utf-8'});
    });
  }
  return app;
}
