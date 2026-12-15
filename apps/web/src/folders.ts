import { db } from './db';
import { digestBytes } from './fileData';
import type { Group, Row } from './history';
import { noteIdentity } from './notebook';

export type FolderState = {
  folders: {id:string; name:string}[];
  assignments: Record<string,string>;
};
export const emptyFolders: FolderState = {folders:[], assignments:{}};

const stateKey = 'folders:v1';
const seededKey = 'folders:seeded:v1';
const skippedKey = 'folders:unassigned:v1';
const encoder = new TextEncoder();
const hashes = new WeakMap<Row | Group, {key:string; hash:string}>();

export function folderKey(row: Row): string {
  // Поиск пересоздаёт обёртку строки, но сохраняет группу при смене найденной версии.
  const owner = 'group' in row ? row.group : row;
  const key = 'key' in owner ? owner.key : 'uuid:' + noteIdentity(owner).rootId.toLowerCase();
  const cached = hashes.get(owner);
  if (cached?.key === key) return cached.hash;
  const hash = digestBytes(encoder.encode(key));
  hashes.set(owner, {key,hash});
  return hash;
}

const nameKey = (name:string) =>
  name.toLowerCase().replace(/\p{Default_Ignorable_Code_Point}/gu,'').trim().replace(/ +/g,' ');
function folderName(input: string) {
  if (typeof input !== 'string' || /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(input)) {
    throw new Error('Введите название папки в одну строку');
  }
  const name = input.normalize('NFC').trim().replace(/\p{Zs}+/gu,' ');
  const key = nameKey(name);
  if (!key || name.length > 80) throw new Error('Введите название папки от 1 до 80 символов');
  if (key === 'все папки' || key === 'без папки') throw new Error('Это название занято фильтром');
  return name;
}

function verifyKey(key: string) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) throw new Error('Некорректный ключ записи');
}

function invalid(): never {
  throw new Error('Не удалось проверить данные папок. Изменения не сохранены');
}

// Не заменяем повреждённую запись пустым списком. Из раскладки принимаем только поля папок и связи.
function checkedState(raw: unknown): FolderState {
  const data = raw as FolderState;
  if (!Array.isArray(data?.folders) || Object.prototype.toString.call(data.assignments) !== '[object Object]') invalid();
  const ids = new Set<string>(), names = new Set<string>();
  const folders = data.folders.map(folder => {
    const id = folder?.id;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id) || id === 'none' || ids.has(id)) invalid();
    const name = folderName(folder.name);
    const key = nameKey(name);
    if (names.has(key)) invalid();
    ids.add(id);
    names.add(key);
    return {id,name};
  });
  for (const key of Object.keys(data.assignments)) {
    verifyKey(key);
    if (!ids.has(data.assignments[key])) invalid();
  }
  return {folders, assignments:data.assignments};
}

type Edit = (state:FolderState, skipped?:Set<string>) => boolean;

function edit(change: Edit, seed = false): Promise<void> {
  return db.transaction('rw', db.meta, async () => {
    const marker = await db.meta.get(seededKey);
    if (marker && marker.value !== true) invalid();
    if (seed && marker) return;
    const [saved,pending] = await db.meta.bulkGet(marker ? [stateKey] : [stateKey,skippedKey]);
    const state = saved ? checkedState(saved.value) : {folders:[], assignments:{}};
    // Пока раскладка не пришла, «Без папки» тоже является явным выбором.
    if (pending && !Array.isArray(pending.value)) invalid();
    const skipped = marker ? undefined : new Set(pending?.value as string[] | undefined);
    skipped?.forEach(verifyKey);
    const count = skipped?.size;
    if (change(state, skipped)) await db.meta.put({key:stateKey, value:state});
    if (seed) {
      if (pending) await db.meta.delete(skippedKey);
      await db.meta.put({key:seededKey, value:true});
    } else if (skipped && count !== skipped.size) {
      if (skipped.size) await db.meta.put({key:skippedKey, value:[...skipped]});
      else await db.meta.delete(skippedKey);
    }
  });
}

function requireFolder(state: FolderState, id: string) {
  const folder = state.folders.find(f => f.id === id);
  if (!folder) throw new Error('Папка не найдена. Выберите другую папку');
  return folder;
}

function uniqueName(state: FolderState, input: string, except?: string) {
  const name = folderName(input), key = nameKey(name);
  if (state.folders.some(f => f.id !== except && nameKey(f.name) === key)) {
    throw new Error('Папка с таким названием уже есть');
  }
  return name;
}

function assign(state: FolderState, keys:string[], id:string|null, skipped?:Set<string>) {
  let changed = false;
  for (const key of keys) {
    verifyKey(key);
    if (id === null) skipped?.add(key);
    else skipped?.delete(key);
    if ((state.assignments[key] ?? null) === id) continue;
    if (id === null) delete state.assignments[key];
    else state.assignments[key] = id;
    changed = true;
  }
  return changed;
}

export async function createFolder(name: string, keys: string[] = []): Promise<string> {
  const id = crypto.randomUUID();
  await edit((state, skipped) => {
    if (state.folders.some(f => f.id === id)) invalid();
    state.folders.push({id, name:uniqueName(state, name)});
    assign(state, keys, id, skipped);
    return true;
  });
  return id;
}

export function renameFolder(id: string, name: string) {
  return edit(state => {
    const folder = requireFolder(state, id);
    const next = uniqueName(state, name, id);
    if (folder.name === next) return false;
    folder.name = next;
    return true;
  });
}

export function deleteFolder(id: string) {
  return edit((state, skipped) => {
    requireFolder(state, id);
    state.folders = state.folders.filter(f => f.id !== id);
    for (const key of Object.keys(state.assignments)) {
      if (state.assignments[key] !== id) continue;
      delete state.assignments[key];
      skipped?.add(key);
    }
    return true;
  });
}

export function moveToFolder(keys: string[], id: string|null) {
  return edit((state, skipped) => {
    if (id !== null) requireFolder(state, id);
    return assign(state, keys, id, skipped);
  });
}

export async function seedFolders(seed: FolderState): Promise<void> {
  if (!seed.folders.length && !Object.keys(seed.assignments).length) return;
  await edit((state, skipped) => {
    const {folders, assignments} = checkedState(seed);
    const byName = new Map(state.folders.map(f => [nameKey(f.name),f.id]));
    const ids = new Set(state.folders.map(f => f.id));
    const targets = new Map<string,string>();
    let changed = false;
    for (const {id,name} of folders) {
      let target = byName.get(nameKey(name));
      if (!target) {
        target = ids.has(id) ? crypto.randomUUID() : id;
        if (ids.has(target)) invalid();
        state.folders.push({id:target,name});
        ids.add(target);
        changed = true;
      }
      targets.set(id, target);
    }
    for (const key of Object.keys(assignments)) {
      if (state.assignments[key] || skipped?.has(key)) continue;
      state.assignments[key] = targets.get(assignments[key])!;
      changed = true;
    }
    return changed;
  }, true);
}
