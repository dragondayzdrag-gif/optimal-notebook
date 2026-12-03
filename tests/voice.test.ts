import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { clearVoiceDraft, importVoice, newVoiceDraft, persistPart, readVoiceDraft, voiceDb, wavHeader } from '../apps/web/src/voiceStorage';
import { inspectVoiceWave } from '../apps/web/src/voiceTranscription';

afterEach(async () => { await voiceDb.delete(); await voiceDb.open(); });

describe('локальный голосовой черновик', () => {
  it('восстанавливает WAV до последней полностью сохранённой порции после перезапуска', async () => {
    const draft = newVoiceDraft();
    const silence = new Blob([new Uint8Array(16000 * 2 * 7)]);
    let updated = await persistPart(draft, 0, new Blob([Uint8Array.of(1, 0)]));
    updated = await persistPart(updated, 1, silence);
    await persistPart(updated, 2, new Blob([Uint8Array.of(2, 0)]));
    voiceDb.close(); await voiceDb.open();
    const record = await readVoiceDraft(draft.id);
    expect(await inspectVoiceWave(record.blob)).toEqual({ channels: 1, rate: 16000, bytes: silence.size + 4, offset: 44 });
    expect(new Uint8Array(await record.blob.slice(44, 46).arrayBuffer())).toEqual(Uint8Array.of(1, 0));
    expect(new Uint8Array(await record.blob.slice(-2).arrayBuffer())).toEqual(Uint8Array.of(2, 0));
    expect(record.durationMs).toBe(7000);
    await clearVoiceDraft(draft.id);
    expect(await voiceDb.parts.count()).toBe(0);
    expect(await voiceDb.drafts.count()).toBe(0);
  });
  it('оставляет оригинал при повторном чтении и обнаруживает отсутствующие порции', async () => {
    const file = new File([wavHeader(2), Uint8Array.of(7, 0)], 'проба.wav', { type: 'audio/wav' });
    const id = await importVoice(file, 1);
    expect(await (await readVoiceDraft(id)).blob.arrayBuffer()).toEqual(await file.arrayBuffer());
    expect(await (await readVoiceDraft(id)).blob.arrayBuffer()).toEqual(await file.arrayBuffer());
    await voiceDb.parts.delete([id, 0]);
    await expect(readVoiceDraft(id)).rejects.toThrow('части записи');
    expect(await voiceDb.drafts.get(id)).toBeDefined();
  });
  it('отклоняет обрезанный WAV и несовместимое содержимое', async () => {
    await expect(inspectVoiceWave(new Blob([wavHeader(10)]))).rejects.toThrow('не полностью');
    await expect(inspectVoiceWave(new Blob(['не аудио']))).rejects.toThrow('WAV PCM');
    await expect(inspectVoiceWave(new Blob([]))).rejects.toThrow('нет данных');
  });
});
