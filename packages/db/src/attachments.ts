import { createHash } from 'node:crypto';
import {
  ATTACHMENT_CHUNK_BYTES, MAX_ATTACHMENT_BYTES, type Attachment,
  type AttachmentInput, type AttachmentPage,
} from '../../shared/src/index';

export class InvalidAttachmentError extends Error {}
export class AttachmentConflictError extends Error {
  constructor(message: string, public current?: {missingChunks: number[]}) { super(message); }
}

export const ATTACHMENT_PAGE_SIZE = 50;
export const MAX_PENDING_BYTES = 3 * MAX_ATTACHMENT_BYTES;
export const MAX_PENDING_COUNT = 256;
export const pendingCutoff = () => new Date(Date.now() - 7 * 86400_000).toISOString();
export const sha256Bytes = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

export interface StoredAttachmentChunk { data: Uint8Array; sha256: string }
type ManifestRow = {sequence: unknown; manifest: unknown};

export function checkedChunk(data: Uint8Array, sha256: string) {
  if (!data.length || data.length > ATTACHMENT_CHUNK_BYTES || sha256Bytes(data) !== sha256) {
    throw new InvalidAttachmentError();
  }
}

export function manifestResult(row: ManifestRow) {
  return (typeof row.manifest === 'string' ? JSON.parse(row.manifest) : row.manifest) as Attachment;
}

export function attachmentPage(rows: ManifestRow[], cursor: number): AttachmentPage {
  const page = rows.slice(0, ATTACHMENT_PAGE_SIZE);
  return {
    attachments: page.map(manifestResult),
    nextCursor: String(page.at(-1)?.sequence ?? cursor),
    hasMore: rows.length > ATTACHMENT_PAGE_SIZE,
  };
}

export function checkUploadOwner(deviceId: string, owner: unknown) {
  if (owner !== deviceId) throw new AttachmentConflictError('UUID вложения уже используется.');
}

export function checkManifestRetry(input: AttachmentInput, existing: Attachment) {
  if (Object.entries(input).some(([key, value]) => existing[key as keyof AttachmentInput] !== value)) {
    throw new AttachmentConflictError('UUID уже принадлежит другому манифесту вложения.');
  }
}

export function checkAttachmentTarget(input: AttachmentInput, target?: {source?: unknown}) {
  if (!target) throw new AttachmentConflictError('Сначала синхронизируйте запись, к которой прикреплён файл.');
  if (input.targetType === 'reminder') return;
  const source = String(target.source);
  const isRevision = /^notebook:note:[a-f0-9-]{36}:[a-f0-9-]{36}$/i.test(source);
  const isRootNote = source === 'notebook:note';
  if (isRevision || (input.targetType === 'note') !== isRootNote) {
    throw new AttachmentConflictError('Вложение должно быть связано с исходной записью выбранного типа.');
  }
}

export class AttachmentDigest {
  readonly count: number;
  private readonly digest = createHash('sha256');
  private readonly written = new Set<number>();
  constructor(private readonly input: AttachmentInput) {
    this.count = Math.ceil(input.size / ATTACHMENT_CHUNK_BYTES);
  }
  add(index: number, part: StoredAttachmentChunk) {
    if (index >= this.count) throw new AttachmentConflictError('Загружено больше частей, чем указано в манифесте.');
    const remaining = this.input.size - index * ATTACHMENT_CHUNK_BYTES;
    if (part.data.length !== Math.min(remaining, ATTACHMENT_CHUNK_BYTES) || sha256Bytes(part.data) !== part.sha256) return;
    this.written.add(index);
    this.digest.update(part.data);
  }
  finish() {
    if (this.written.size !== this.count) {
      const missingChunks = Array.from({length: this.count}, (_, index) => index)
        .filter(index => !this.written.has(index));
      throw new AttachmentConflictError('Загрузите отсутствующие или повреждённые части файла.', {missingChunks});
    }
    if (this.digest.digest('hex') !== this.input.sha256) {
      throw new AttachmentConflictError('Контрольная сумма файла не совпадает с манифестом.');
    }
  }
}
