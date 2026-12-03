import Dexie, { type Table } from 'dexie';
import { MAX_ATTACHMENT_BYTES } from '../../../packages/shared/src/index';

export const SAMPLE_RATE = 16000;
export interface VoiceRecording {
  id: string;
  blob: Blob;
  filename: string;
  mimeType: string;
  durationMs: number;
  createdAt: string;
}
export type VoiceDraft = Omit<VoiceRecording, 'blob'> & { size: number; frames: number; pcm: boolean };
interface Part { id: string; index: number; blob: Blob }

class VoiceDatabase extends Dexie {
  drafts!: Table<VoiceDraft, string>;
  parts!: Table<Part, [string, number]>;
  constructor() {
    super('vault-terminal-voice-drafts');
    this.version(1).stores({ drafts: 'id,createdAt', parts: '[id+index],id' });
  }
}
export const voiceDb = new VoiceDatabase();

export function newVoiceDraft(): VoiceDraft {
  const createdAt = new Date().toISOString();
  return {
    id: crypto.randomUUID(), createdAt, mimeType: 'audio/wav',
    filename: 'Голосовая запись ' + createdAt.replace(/[.:]/g, '-') + '.wav',
    frames: 0, size: 0, durationMs: 0, pcm: true,
  };
}
export function wavHeader(bytes: number) {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, 'RIFF'); view.setUint32(4, bytes + 36, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true); view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data');
  view.setUint32(40, bytes, true);
  return header;
}
export async function persistPart(draft: VoiceDraft, index: number, pcm: Blob) {
  const size = draft.size + pcm.size;
  const frames = size / 2;
  const next = { ...draft, size, frames, durationMs: Math.round(frames * 1000 / SAMPLE_RATE) };
  await voiceDb.transaction('rw', voiceDb.drafts, voiceDb.parts, async () => {
    await voiceDb.parts.add({ id: draft.id, index, blob: pcm });
    await voiceDb.drafts.put(next);
  });
  return next;
}
export function validateVoiceSize(size: number) {
  if (!size) throw new Error('В аудиофайле нет данных');
  if (size > MAX_ATTACHMENT_BYTES) throw new Error('Запись превышает лимит вложения 128 МиБ');
}
export async function importVoice(file: File, durationMs: number) {
  validateVoiceSize(file.size);
  const draft = { ...newVoiceDraft(), filename: file.name, size: file.size, durationMs, pcm: false };
  await voiceDb.transaction('rw', voiceDb.drafts, voiceDb.parts, async () => {
    await voiceDb.drafts.add(draft);
    await voiceDb.parts.add({ id: draft.id, index: 0, blob: file });
  });
  return draft.id;
}
export async function readVoiceDraft(id: string): Promise<VoiceRecording> {
  return voiceDb.transaction('r', voiceDb.drafts, voiceDb.parts, async () => {
    const draft = await voiceDb.drafts.get(id);
    if (!draft?.size) throw new Error('В черновике ещё нет звука');
    const parts = await voiceDb.parts.where('[id+index]').between([id, 0], [id, Dexie.maxKey]).toArray();
    const blobs = parts.map(part => part.blob);
    if (blobs.reduce((size, blob) => size + blob.size, 0) !== draft.size) throw new Error('Не удалось прочитать все части записи');
    const blob = new Blob(draft.pcm ? [wavHeader(draft.size), ...blobs] : blobs, { type: draft.mimeType });
    return { ...draft, blob };
  });
}
export async function clearVoiceDraft(id: string) {
  await voiceDb.transaction('rw', voiceDb.drafts, voiceDb.parts, async () => {
    await voiceDb.parts.where('id').equals(id).delete();
    await voiceDb.drafts.delete(id);
  });
}
