import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { exportData, saveNote, saveReminder, VaultDB } from '../apps/web/src/db';
import { exportNativeJson, isNativeAndroid } from '../apps/web/src/native';

vi.mock('@capacitor/core', () => ({Capacitor:{getPlatform:vi.fn()}}));
vi.mock('@capacitor/filesystem', () => ({
  Directory:{Documents:'DOCUMENTS'}, Encoding:{UTF8:'utf8'},
  Filesystem:{writeFile:vi.fn(), readFile:vi.fn()},
}));
vi.mock('@capacitor/share', () => ({Share:{canShare:vi.fn(), share:vi.fn()}}));

const name = 'vault-terminal-2026-01-01.json';
const contents = '{"text":"Пример 🐝"}';
const uri = (path: string) => 'file:///Documents/' + path;
const files = new Map<string, string>();

describe('экспорт JSON на Android', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    files.clear();
    vi.mocked(Capacitor.getPlatform).mockReturnValue('android');
    vi.mocked(Filesystem.writeFile).mockImplementation(async options => {
      expect(options).toMatchObject({directory:Directory.Documents, encoding:Encoding.UTF8, recursive:true});
      expect(options.path).toMatch(/^VaultTerminal\/vault-terminal-2026-01-01-[\w-]+\.json$/);
      expect(typeof options.data).toBe('string');
      files.set(uri(options.path), String(options.data));
      return {uri:uri(options.path)};
    });
    vi.mocked(Filesystem.readFile).mockImplementation(async options => {
      expect(options).toMatchObject({directory:Directory.Documents, encoding:Encoding.UTF8});
      const data = files.get(uri(options.path));
      if (data === undefined) throw new Error('Нет файла');
      return {data};
    });
    vi.mocked(Share.canShare).mockResolvedValue({value:true});
    vi.mocked(Share.share).mockResolvedValue({});
  });

  it('выбирает нативный экспорт только на Android', () => {
    expect(isNativeAndroid()).toBe(true);
    for (const platform of ['web', 'ios']) {
      vi.mocked(Capacitor.getPlatform).mockReturnValue(platform);
      expect(isNativeAndroid()).toBe(false);
    }
  });

  it('сохраняет оригиналы, напоминания, очередь и конфликты без перезаписи предыдущего файла', async () => {
    const db = new VaultDB('test-export-' + crypto.randomUUID());
    try {
      const text = '  Ёж 🐝\r\nВторая строка\n';
      const noteId = await saveNote(text, db);
      await saveReminder({noteId, title:'Дело', body:'Описание', remindAt:'2026-01-01T12:00:00Z',
        timezone:'UTC', status:'PENDING'}, db);
      await db.meta.put({key:'conflict:test', value:{text:'Сохранённая версия'}});
      const data = await exportData(db);
      expect(data.format).toBe('vault-terminal-raw-v1');
      expect(data.notes[0].text).toBe(text);
      expect(data.reminders[0].noteId).toBe(noteId);
      expect(data.queue).toHaveLength(2);
      expect(data.recovery[0].value).toEqual({text:'Сохранённая версия'});
      const json = JSON.stringify(data, null, 2);
      const first = await exportNativeJson(name, json);
      expect(Share.share).toHaveBeenCalledWith(expect.objectContaining({files:[first]}));
      const second = await exportNativeJson(name, contents);
      expect(second).not.toBe(first);
      expect(files.get(first)).toBe(json);
      expect(files.get(second)).toBe(contents);
      expect(await db.queue.toArray()).toEqual(data.queue);
    } finally {
      await db.delete();
    }
  });

  it('не подтверждает запись и не открывает отправку до завершения проверки', async () => {
    let finish!: (result: {data:string}) => void;
    const pending = new Promise<{data:string}>(resolve => { finish = resolve; });
    vi.mocked(Filesystem.readFile).mockReturnValueOnce(pending);
    const success = vi.fn();
    const done = exportNativeJson(name, contents).then(success);
    await vi.waitFor(() => expect(Filesystem.readFile).toHaveBeenCalledOnce());
    expect(success).not.toHaveBeenCalled();
    expect(Share.share).not.toHaveBeenCalled();
    finish({data:contents});
    await done;
    expect(success).toHaveBeenCalledOnce();
  });

  it.each(['write', 'read', 'mismatch'])('не объявляет файл проверенным при сбое %s', async failure => {
    if (failure === 'write') vi.mocked(Filesystem.writeFile).mockRejectedValueOnce(new Error('Нет места'));
    if (failure === 'read') vi.mocked(Filesystem.readFile).mockRejectedValueOnce(new Error('Нет доступа'));
    if (failure === 'mismatch') vi.mocked(Filesystem.readFile).mockResolvedValueOnce({data:contents + ' '});
    await expect(exportNativeJson(name, contents)).rejects.toThrow();
    if (failure === 'write') expect(Filesystem.readFile).not.toHaveBeenCalled();
    expect(Share.share).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'unavailable', 'error'])('сохраняет проверенный файл при исходе меню %s', async outcome => {
    if (outcome === 'cancel') vi.mocked(Share.share).mockRejectedValueOnce(new Error('Share canceled'));
    if (outcome === 'unavailable') vi.mocked(Share.canShare).mockResolvedValueOnce({value:false});
    if (outcome === 'error') vi.mocked(Share.canShare).mockRejectedValueOnce(new Error('Нет меню'));
    const saved = await exportNativeJson(name, contents);
    expect(files.get(saved)).toBe(contents);
    expect(Filesystem.readFile).toHaveBeenCalledOnce();
    expect(Share.share).toHaveBeenCalledTimes(outcome === 'cancel' ? 1 : 0);
  });
});
