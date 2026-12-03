import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { afterEach, expect, it } from 'vitest';
import { createApp } from '../apps/server/src/app';
import { SqliteStore } from '../packages/db/src/store';
import { APP_VERSION, PROTOCOL_VERSION, type AttachmentInput, type NoteInput } from '../packages/shared/src/index';

process.env.VT_DESKTOP_EMBEDDED = '1';
const {syncVault} = await import('../apps/desktop-sync/src/index');

const PART_BYTES = 256 * 1024;
const MAX_BYTES = 128 * 1024 * 1024;
const createdAt = '2026-09-06T10:00:00Z';
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const pathFor = (id: string, index?: number) => '/api/v1/attachments/' + id +
  (index === undefined ? '' : '/chunks/' + index);
const stores = new Set<SqliteStore>();
const directories: string[] = [];
const httpServers: ServerType[] = [];
afterEach(async () => {
  for (const server of httpServers.splice(0)) {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  for (const store of stores) store.close();
  stores.clear();
  for (const directory of directories.splice(0)) await rm(directory, {recursive: true, force: true});
});

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'vt-attachments-test-'));
  directories.push(directory);
  return directory;
}

function database(path = ':memory:') {
  const store = new SqliteStore(path);
  stores.add(store);
  return store;
}

function identity(role: 'client' | 'desktop' = 'client') {
  return {id: randomUUID(), role, token: randomUUID()};
}

function requestWith(fetcher: typeof fetch, origin = 'http://localhost', device?: ReturnType<typeof identity>) {
  return (path: string, method = 'GET', body?: unknown, overrides?: Record<string, string>) => fetcher(origin + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Device-Id': device?.id ?? randomUUID(),
      'X-Device-Role': device?.role ?? 'client',
      'X-Protocol-Version': PROTOCOL_VERSION,
      'X-App-Version': APP_VERSION,
      ...(device && {Authorization: 'Bearer ' + device.token}),
      ...overrides,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function fixture(store: SqliteStore, client = identity(), desktop = identity('desktop')) {
  const app = createApp(store, {authRequired: true, origin: 'http://localhost'});
  const fetcher: typeof fetch = async (url, init) => app.request(String(url), init);
  return {fetcher, client, desktop, clientRequest: requestWith(fetcher, undefined, client)};
}

function register(store: SqliteStore, ...devices: ReturnType<typeof identity>[]) {
  for (const device of devices) store.addDevice(device.id, 'Test', device.role, device.token);
}

function newNote(deviceId: string, source = 'notebook:note'): NoteInput {
  return {id: randomUUID(), deviceId, source, text: '  RAW\r\nПример 🐝\n\n', clientCreatedAt: createdAt, contentType: 'text/plain'};
}

function manifest(targetId: string, data: Buffer, targetType: AttachmentInput['targetType'] = 'note'): AttachmentInput {
  return {id: randomUUID(), targetId, targetType, filename: 'Тест 📎.pdf', mimeType: 'application/pdf',
    clientCreatedAt: createdAt, size: data.length, sha256: sha256(data)};
}

function chunk(data: Buffer) {
  return {data: data.toString('base64'), sha256: sha256(data)};
}

it('resumes uncommitted chunks after SQLite restart and preserves the original through duplicate and conflicting requests', async () => {
  const sqlitePath = join(await temporaryDirectory(), 'notebook.sqlite');
  const store = database(sqlitePath);
  const {client, desktop, clientRequest} = fixture(store);
  register(store, client, desktop);
  const note = newNote(client.id);
  const first = Buffer.alloc(PART_BYTES, 0x37);
  const last = Buffer.from([0x00, 0x80, 0xff]);
  const input = manifest(note.id, Buffer.concat([first, last]));
  expect((await clientRequest('/api/v1/notes', 'POST', note)).status).toBe(201);
  expect((await clientRequest(pathFor(input.id, 0), 'PUT', chunk(first))).status).toBe(200);
  expect((await clientRequest(pathFor(input.id, 0))).status).toBe(404);
  expect(await (await clientRequest('/api/v1/attachments')).json()).toMatchObject({attachments: []});
  const missing = await clientRequest(pathFor(input.id), 'PUT', input);
  expect(missing.status).toBe(409);
  expect(await missing.json()).toMatchObject({current: {missingChunks: [1]}});
  store.close();
  stores.delete(store);

  const restarted = fixture(database(sqlitePath), client, desktop).clientRequest;
  expect((await restarted(pathFor(input.id, 0), 'PUT', chunk(first))).status).toBe(200);
  expect((await restarted(pathFor(input.id, 0), 'PUT', chunk(Buffer.alloc(PART_BYTES, 5)))).status).toBe(409);
  expect((await restarted(pathFor(input.id, 1), 'PUT', {...chunk(last), sha256: sha256(first)})).status).toBe(400);
  expect((await restarted(pathFor(input.id, 1), 'PUT', chunk(last))).status).toBe(200);
  expect((await restarted(pathFor(input.id), 'PUT', {...input, sha256: sha256(first)})).status).toBe(409);
  const committed = await restarted(pathFor(input.id), 'PUT', input);
  expect(committed.status).toBe(201);
  const duplicate = await restarted(pathFor(input.id), 'PUT', input);
  expect(duplicate.status).toBe(200);
  expect((await duplicate.json()).attachment).toEqual((await committed.json()).attachment);
  expect((await restarted(pathFor(input.id), 'PUT', {...input, filename: 'другое.pdf'})).status).toBe(409);
  expect(await (await restarted(pathFor(input.id, 0))).json()).toEqual({id: input.id, index: 0, ...chunk(first)});
  expect(await (await restarted(pathFor(input.id, 1))).json()).toEqual({id: input.id, index: 1, ...chunk(last)});
  expect(await (await restarted('/api/v1/attachments')).json()).toMatchObject({attachments: [input], hasMore: false});
});

it('enforces attachment access, protocol, origin and size before exposing committed files', async () => {
  const store = database();
  const {fetcher, client, desktop, clientRequest} = fixture(store);
  const second = identity();
  register(store, client, desktop, second);
  const desktopRequest = requestWith(fetcher, undefined, desktop);
  const secondRequest = requestWith(fetcher, undefined, second);
  const anonymousRequest = requestWith(fetcher);
  const note = newNote(client.id);
  const part = Buffer.from([0x00, 0x80, 0xff]);
  const input = manifest(note.id, part);
  expect((await clientRequest('/api/v1/notes', 'POST', note)).status).toBe(201);
  expect((await anonymousRequest('/api/v1/attachments')).status).toBe(401);
  expect((await desktopRequest(pathFor(input.id, 0), 'PUT', chunk(part), {'X-Device-Role': 'client'})).status).toBe(403);
  expect((await desktopRequest(pathFor(input.id), 'PUT', input)).status).toBe(403);
  expect((await clientRequest(pathFor(input.id, 0), 'PUT', chunk(part), {'X-Protocol-Version': 'incompatible'})).status).toBe(426);
  expect((await clientRequest(pathFor(input.id, 0), 'PUT', chunk(part), {Origin: 'https://other.invalid'})).status).toBe(403);
  expect((await clientRequest(pathFor(input.id, 512), 'PUT', chunk(part))).status).toBe(400);
  expect((await clientRequest(pathFor(input.id, 0), 'PUT', chunk(Buffer.alloc(PART_BYTES + 1)))).status).toBe(400);
  expect((await clientRequest(pathFor(input.id, 0), 'PUT', {data: 'AID_', sha256: sha256(part)})).status).toBe(400);
  expect((await clientRequest(pathFor(input.id, 0), 'PUT', {data: 'A'.repeat(512 * 1024), sha256: sha256(part)})).status).toBe(413);
  expect((await clientRequest(pathFor(input.id, 0), 'PUT', chunk(part))).status).toBe(200);
  expect((await secondRequest(pathFor(input.id, 0), 'PUT', chunk(part))).status).toBe(409);
  expect((await secondRequest(pathFor(input.id), 'PUT', input)).status).toBe(409);
  expect((await desktopRequest(pathFor(input.id, 0))).status).toBe(404);
  expect((await clientRequest(pathFor(input.id), 'PUT', {...input, size: MAX_BYTES + 1})).status).toBe(400);
  expect((await clientRequest(pathFor(input.id), 'PUT', {...input, filename: 'invalid/name.pdf'})).status).toBe(400);
  expect((await clientRequest(pathFor(input.id), 'PUT', input)).status).toBe(201);
  expect((await anonymousRequest(pathFor(input.id, 0))).status).toBe(401);
  expect((await desktopRequest(pathFor(input.id, 0))).status).toBe(200);
  store.revokeDevice(desktop.id);
  expect((await desktopRequest(pathFor(input.id, 0))).status).toBe(401);
});

it('delivers an empty note attachment, legacy idea attachment and reminder attachment with working Markdown paths', async () => {
  const root = await temporaryDirectory();
  const store = database();
  const {fetcher, client, desktop, clientRequest} = fixture(store);
  register(store, client, desktop);
  const note = newNote(client.id);
  const idea = newNote(client.id, 'vault-terminal-web');
  for (const raw of [note, idea]) expect((await clientRequest('/api/v1/notes', 'POST', raw)).status).toBe(201);
  const reminder = {id: randomUUID(), noteId: note.id, title: 'Тест', body: 'Проверить привязку',
    remindAt: createdAt, timezone: 'UTC', status: 'PENDING', createdAt, updatedAt: createdAt, version: 1};
  expect((await clientRequest('/api/v1/reminders', 'POST', {operationId: randomUUID(), baseVersion: 0, reminder})).status).toBe(201);
  const nonempty = Buffer.from([0x00, 0x80, 0xff]);
  const empty = manifest(note.id, Buffer.alloc(0));
  const targets = [manifest(idea.id, nonempty, 'idea'), manifest(reminder.id, nonempty, 'reminder')];
  expect((await clientRequest(pathFor(empty.id), 'PUT', {...empty, targetId: randomUUID()})).status).toBe(409);
  expect((await clientRequest(pathFor(empty.id), 'PUT', {...empty, targetType: 'idea'})).status).toBe(409);
  expect((await clientRequest(pathFor(empty.id), 'PUT', empty)).status).toBe(201);
  expect((await clientRequest(pathFor(empty.id, 0))).status).toBe(404);
  for (const input of targets) {
    expect((await clientRequest(pathFor(input.id, 0), 'PUT', chunk(nonempty))).status).toBe(200);
    expect((await clientRequest(pathFor(input.id), 'PUT', input)).status).toBe(201);
  }

  const options = {root, fetcher, deviceId: desktop.id, token: desktop.token, serverUrl: 'http://localhost'};
  expect(await syncVault(options)).toMatchObject({delivered: 2, attachmentsDelivered: 3});
  expect(await syncVault(options)).toMatchObject({delivered: 0, attachmentsDelivered: 0});
  for (const raw of [note, idea]) {
    const markdown = await readFile(join(root, '00_Inbox', raw.id + '.md'), 'utf8');
    expect(markdown.slice(markdown.indexOf('\n---\n\n') + 6)).toBe(raw.text);
    expect(store.getNote(raw.id)).toMatchObject({status: 'VAULT_INBOX', text: raw.text});
  }
  for (const input of [empty, ...targets]) {
    expect(await readFile(join(root, 'Attachments', input.id + '.pdf'))).toEqual(input.size ? nonempty : Buffer.alloc(0));
    const links = join(root, 'Attachments', 'Links', input.targetType, input.targetId);
    expect(await readdir(links)).toEqual([input.id + '.md']);
    const markdown = await readFile(join(links, input.id + '.md'), 'utf8');
    expect(markdown).toContain(`[[Attachments/${input.id}.pdf|`);
    const targetDirectory = input.targetType === 'reminder' ? 'Attachments/Reminders' : '00_Inbox';
    expect(markdown).toContain(`[[${targetDirectory}/${input.targetId}|`);
    expect((await stat(join(root, targetDirectory, input.targetId + '.md'))).isFile()).toBe(true);
  }
  expect(await readFile(join(root, 'Attachments', 'Reminders', reminder.id + '.md'), 'utf8'))
    .toContain(`[[${note.id}|Исходная запись]]`);
});

it('rejects a damaged desktop transfer, retries it, and preserves a conflicting local file', async () => {
  const root = await temporaryDirectory();
  const store = database();
  const {fetcher, client, desktop, clientRequest} = fixture(store);
  register(store, client, desktop);
  const note = newNote(client.id);
  const original = Buffer.from([0x00, 0x80, 0xff]);
  const conflicting = Buffer.from([0x56, 0x7a, 0xff]);
  const input = manifest(note.id, original);
  expect((await clientRequest('/api/v1/notes', 'POST', note)).status).toBe(201);
  expect((await clientRequest(pathFor(input.id, 0), 'PUT', chunk(original))).status).toBe(200);
  expect((await clientRequest(pathFor(input.id), 'PUT', input)).status).toBe(201);
  await mkdir(join(root, 'Attachments'));
  const localFile = join(root, 'Attachments', input.id + '.pdf');
  await writeFile(localFile, conflicting);
  const options = {root, deviceId: desktop.id, token: desktop.token, serverUrl: 'http://localhost'};
  const corrupted: typeof fetch = async (url, init) => {
    const response = await fetcher(url, init);
    if (!String(url).endsWith(pathFor(input.id, 0))) return response;
    return Response.json({...await response.json(), data: conflicting.toString('base64')});
  };
  await expect(syncVault({...options, fetcher: corrupted})).rejects.toThrow('контрольная сумма');
  expect(await readFile(localFile)).toEqual(conflicting);
  expect(await readdir(join(root, 'Attachments', 'Conflicts'))).toEqual([]);
  expect(await readdir(join(root, '.vault-terminal'))).not.toContainEqual(expect.stringMatching(/^attachment-checkpoint-/));

  expect(await syncVault({...options, fetcher})).toMatchObject({attachmentsDelivered: 1});
  expect(await syncVault({...options, fetcher})).toMatchObject({attachmentsDelivered: 0});
  const copy = input.id + '-' + input.sha256 + '.pdf';
  expect(await readdir(join(root, 'Attachments', 'Conflicts'))).toEqual([copy]);
  expect(await readFile(localFile)).toEqual(conflicting);
  expect(await readFile(join(root, 'Attachments', 'Conflicts', copy))).toEqual(original);
  const link = join(root, 'Attachments', 'Links', 'note', note.id, input.id + '.md');
  expect(await readFile(link, 'utf8')).toContain(`[[Attachments/Conflicts/${copy}|`);
});

it('keeps desktop attachment data inside the vault and gives active file types an inert extension', async () => {
  const root = await temporaryDirectory();
  const outside = await temporaryDirectory();
  const store = database();
  const {fetcher, client, desktop, clientRequest} = fixture(store);
  register(store, client, desktop);
  const note = newNote(client.id);
  const content = Buffer.from('Plain text fixture');
  const input = {...manifest(note.id, content), filename: 'Документ.html', mimeType: 'text/html'};
  expect((await clientRequest('/api/v1/notes', 'POST', note)).status).toBe(201);
  expect((await clientRequest(pathFor(input.id, 0), 'PUT', chunk(content))).status).toBe(200);
  expect((await clientRequest(pathFor(input.id), 'PUT', input)).status).toBe(201);
  const options = {root, fetcher, deviceId: desktop.id, token: desktop.token, serverUrl: 'http://localhost'};
  const linkedDirectory = join(root, 'Attachments');
  await symlink(outside, linkedDirectory, 'junction');
  await expect(syncVault(options)).rejects.toThrow('ссылкой');
  expect(await readdir(outside)).toEqual([]);
  await rm(linkedDirectory);
  expect(await syncVault(options)).toMatchObject({attachmentsDelivered: 1});
  expect(await readdir(linkedDirectory)).toEqual(expect.arrayContaining([input.id + '.bin', 'Links']));
  expect(await readdir(linkedDirectory)).not.toContain(input.id + '.html');
  expect(await readFile(join(linkedDirectory, input.id + '.bin'))).toEqual(content);
});

it('transfers exactly 128 MiB over HTTP in 512 parts and verifies the desktop file hash', async () => {
  const root = await temporaryDirectory();
  const store = database();
  const client = identity();
  const desktop = identity('desktop');
  register(store, client, desktop);
  const app = createApp(store, {authRequired: true, origin: 'http://localhost'});
  const origin = await new Promise<string>(resolve => {
    const server = serve({fetch: app.fetch, hostname: '127.0.0.1', port: 0}, info => resolve('http://127.0.0.1:' + info.port));
    httpServers.push(server);
  });
  const request = requestWith(fetch, origin, client);
  const note = newNote(client.id);
  expect((await request('/api/v1/notes', 'POST', note)).status).toBe(201);
  const expected = createHash('sha256');
  const payload = Buffer.alloc(PART_BYTES, 0x9a);
  const id = randomUUID();
  for (let index = 0; index < 512; index++) {
    payload.writeUInt32BE(index);
    expected.update(payload);
    const body = chunk(payload);
    const response = await request(pathFor(id, index), 'PUT', body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({id, index, sha256: body.sha256});
  }
  const hash = expected.digest('hex');
  const input = {...manifest(note.id, Buffer.alloc(0)), id, size: MAX_BYTES, sha256: hash};
  expect((await request(pathFor(id), 'PUT', input)).status).toBe(201);
  expect(await syncVault({root, deviceId: desktop.id, token: desktop.token, serverUrl: origin}))
    .toMatchObject({delivered: 1, attachmentsDelivered: 1});
  const file = join(root, 'Attachments', id + '.pdf');
  expect((await stat(file)).size).toBe(MAX_BYTES);
  const actual = createHash('sha256');
  for await (const bytes of createReadStream(file)) actual.update(bytes);
  expect(actual.digest('hex')).toBe(hash);
}, 60_000);
