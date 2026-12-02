import { createHash, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../apps/server/src/app';
import { SqliteStore } from '../packages/db/src/store';
import { APP_VERSION, PROTOCOL_VERSION } from '../packages/shared/src/index';

const base = '/api/v1/backups';
const maxBytes = 350 * 1024;
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
// Сервер видит только байты оболочки. Ключи и расшифровка здесь не нужны.
function envelope(size = 33, marker = 0) {
  const bytes = Buffer.alloc(size, marker);
  bytes.write('ALB1');
  return bytes;
}

describe('неизменяемые серверные копии', () => {
  let store: SqliteStore;
  let app: ReturnType<typeof createApp>;
  const pc = randomUUID(), token = randomUUID();
  const origin = 'http://localhost';
  const common = {'Content-Type':'application/json', 'X-Protocol-Version':PROTOCOL_VERSION,
    'X-App-Version':APP_VERSION, 'X-Device-Id':pc};
  const desktop = {...common, Authorization:'Bearer ' + token};

  beforeEach(() => {
    store = new SqliteStore(':memory:');
    store.addDevice(pc, 'ПК', 'desktop', token);
    app = createApp(store, {origin, authRequired:true});
  });
  afterEach(() => {
    vi.useRealTimers();
    store.close();
  });

  async function request(path: string, method = 'GET', body?: unknown, headers: HeadersInit = desktop) {
    const response = await app.request(path, {method, headers, body:JSON.stringify(body)});
    expect(response.headers.get('cache-control')).toBe('no-store');
    return response;
  }
  const put = (bytes: Buffer, id = hash(bytes)) =>
    request(base + '/' + id, 'PUT', {data:bytes.toString('base64')});
  async function list() {
    const response = await request(base);
    expect(response.status).toBe(200);
    return response.json();
  }

  it('не регистрирует устройство на незащищённом сервере и требует токен ПК для всех трёх операций', async () => {
    const bytes = envelope(), id = hash(bytes);
    const denied = async (headers: HeadersInit, status: number) => {
      const item = base + '/' + id;
      for (const response of [
        await request(base, 'GET', undefined, headers),
        await request(item, 'GET', undefined, headers),
        await request(item, 'PUT', {data:bytes.toString('base64')}, headers)
      ]) {
        expect(response.status).toBe(status);
        expect(await response.text()).not.toContain(bytes.toString('base64'));
      }
    };
    const protectedApp = app;
    app = createApp(store, {origin, authRequired:false});
    const guest = randomUUID();
    expect(await (await app.request('/api/health')).json()).not.toHaveProperty('backupVersion');
    await denied({...common, 'X-Device-Id':guest, 'X-Device-Role':'desktop'}, 403);
    expect(store.getDevice(guest)).toBeUndefined();
    app = protectedApp;
    expect(await (await app.request('/api/health')).json()).toMatchObject({
      ok:true, authRequired:true, protocolVersion:PROTOCOL_VERSION, backupVersion:1
    });
    expect((await put(bytes)).status).toBe(201);
    const client = randomUUID(), clientToken = randomUUID(), cookie = randomUUID();
    store.addDevice(client, 'Клиент', 'client', clientToken);
    store.addSession(cookie, pc);
    await denied(common, 401);
    await denied({...common, Cookie:'vt_session=' + cookie}, 401);
    await denied({...common, 'X-Device-Id':client, 'X-Device-Role':'desktop', Authorization:'Bearer ' + clientToken}, 403);
    store.revokeDevice(pc);
    await denied(desktop, 401);
  });

  it('возвращает второму ПК исходные байты и список от новых к старым без служебных данных', async () => {
    const createdAt = '2026-01-01T00:00:00.000Z', later = '2026-01-02T00:00:00.000Z';
    vi.useFakeTimers({toFake:['Date'], now:Date.parse(createdAt)});
    store.putNote({id:randomUUID(), deviceId:pc, text:'Заметка', clientCreatedAt:createdAt, contentType:'text/plain', source:'test'});
    store.mutateReminder({operationId:randomUUID(), baseVersion:0, reminder:{id:randomUUID(),
      noteId:null, title:'Дело', body:'', version:1, status:'PENDING', remindAt:later,
      timezone:'UTC', createdAt, updatedAt:createdAt}});
    store.putVaultFile({path:'Test.md', content:'old', sha256:hash(Buffer.from('old')), modifiedAt:createdAt});
    const existing = () => Promise.all(['notes', 'reminders', 'vault/files', 'sync'].map(async route => {
      const response = await request('/api/v1/' + route);
      expect(response.status).toBe(200);
      return response.json();
    }));
    const before = await existing();
    const small = envelope(), big = envelope(maxBytes, 255), id = hash(small);
    const first = await put(small);
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({id});
    vi.setSystemTime(Date.parse(later));
    expect((await put(big)).status).toBe(201);
    const retry = await put(small);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({id});
    expect((await put(big, id)).status).toBe(400);
    expect([404,405]).toContain((await request(base + '/' + id, 'DELETE')).status);
    expect(await list()).toEqual({backups:[
      {id:hash(big), size:maxBytes, createdAt:later}, {id, size:33, createdAt}
    ]});
    const other = randomUUID(), otherToken = randomUUID();
    store.addDevice(other, 'Другой ПК', 'desktop', otherToken);
    for (const bytes of [small, big]) {
      const response = await request(base + '/' + hash(bytes), 'GET', undefined,
        {...common, 'X-Device-Id':other, Authorization:'Bearer ' + otherToken});
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({id:hash(bytes), data:bytes.toString('base64')});
    }
    expect(await existing()).toEqual(before);
  });

  it('отвергает неверные оболочки, идентификаторы, лишние поля и неканонический base64 без записи', async () => {
    const valid = envelope(34), id = hash(valid), data = valid.toString('base64');
    const wrongMagic = envelope();
    wrongMagic[0] |= 0x80;
    for (const invalid of [envelope(32), envelope(maxBytes + 1), wrongMagic]) {
      expect((await put(invalid)).status).toBe(400);
    }
    for (const invalid of [id.toUpperCase(), id.slice(1), 'z'.repeat(64)]) {
      expect((await put(valid, invalid)).status).toBe(400);
      expect((await request(base + '/' + invalid)).status).toBe(400);
    }
    const item = base + '/' + id;
    expect((await request(item)).status).toBe(404);
    for (const body of [
      {}, {data:null}, {data:'?' + data}, {data:data.slice(0, -2)},
      {data:data + '\n'}, {data, path:'private-fixture.md'}, {data, key:'private-fixture-key'}
    ]) {
      const response = await request(item, 'PUT', body);
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain('private-fixture');
    }
    expect((await request(item, 'PUT', {data:'a'.repeat(512 * 1024)})).status).toBe(413);
    expect(await list()).toEqual({backups:[]});
  });

  it('последнее место достаётся одному запросу, повтор не расходует квоту', async () => {
    for (let i = 0; i < 99; i++) {
      const bytes = envelope(33, i);
      store.putBackup(hash(bytes), bytes);
    }
    const replies = await Promise.all([put(envelope(33, 99)), put(envelope(33, 100))]);
    expect(replies.map(r => r.status).sort()).toEqual([201, 409]);
    expect((await put(envelope())).status).toBe(200);
    expect((await list()).backups).toHaveLength(100);
  });
});
