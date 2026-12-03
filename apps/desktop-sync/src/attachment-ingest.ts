import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, open, unlink } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { z } from 'zod';
import {
  ATTACHMENT_CHUNK_BYTES, attachmentChunkSchema, attachmentSchema, idSchema,
  safeVaultMarkdownPath, type Attachment,
} from '../../../packages/shared/src/index';
import { ensureVaultDirectory, readRegular, writeExclusive } from './ingest';

type DesktopRequest = <T>(path: string, init?: RequestInit) => Promise<T>;
const downloadSchema = attachmentChunkSchema.extend({id: idSchema, index: z.number().int().nonnegative()});
const safeExtensions = new Set([
  '.aac', '.avif', '.bmp', '.csv', '.docx', '.flac', '.gif', '.heic', '.jpeg', '.jpg', '.m4a', '.mkv',
  '.mov', '.mp3', '.mp4', '.oga', '.ogg', '.opus', '.pdf', '.png', '.pptx', '.txt', '.wav', '.webm',
  '.webp', '.xlsx', '.zip',
]);

async function fileMatches(path: string, attachment: Attachment): Promise<boolean | undefined> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Вложение в vault должно быть обычным файлом.');
    if (info.size !== attachment.size) return false;
    const file = await open(path, 'r');
    try {
      const digest = createHash('sha256');
      for await (const chunk of file.createReadStream({autoClose: false})) digest.update(chunk);
      return digest.digest('hex') === attachment.sha256;
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function writeAttachment(directory: string, filename: string, attachment: Attachment, request: DesktopRequest) {
  const destination = join(directory, filename);
  const existing = await fileMatches(destination, attachment);
  if (existing !== undefined) return existing;

  const temporary = join(directory, '.vt-attachment-' + randomUUID() + '.tmp');
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      const digest = createHash('sha256');
      for (let offset = 0, index = 0; offset < attachment.size; offset += ATTACHMENT_CHUNK_BYTES, index++) {
        const path = '/api/v1/attachments/' + attachment.id + '/chunks/' + index;
        const part = downloadSchema.parse(await request<unknown>(path));
        const data = Buffer.from(part.data, 'base64');
        if (part.id !== attachment.id || part.index !== index || data.toString('base64') !== part.data ||
            data.length !== Math.min(attachment.size - offset, ATTACHMENT_CHUNK_BYTES) ||
            createHash('sha256').update(data).digest('hex') !== part.sha256) {
          throw new Error('Не совпадает контрольная сумма или размер части вложения.');
        }
        digest.update(data);
        await file.writeFile(data);
      }
      if (digest.digest('hex') !== attachment.sha256) throw new Error('Не совпадает контрольная сумма вложения.');
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await link(temporary, destination);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      return (await fileMatches(destination, attachment)) === true;
    }
  } finally {
    await unlink(temporary);
  }
}

async function targetLink(root: string, attachment: Attachment, request: DesktopRequest) {
  if (attachment.targetType === 'reminder') {
    const directory = await ensureVaultDirectory(root, 'Attachments/Reminders');
    const path = join(directory, attachment.targetId + '.md');
    if (await readRegular(path) === undefined) {
      const result = await request<{reminder: {noteId: string | null}}>('/api/v1/reminders/' + attachment.targetId);
      const noteId = idSchema.nullable().parse(result.reminder.noteId);
      const body = `---\nreminder_id: ${JSON.stringify(attachment.targetId)}\n---\n\n# Напоминание\n` +
        (noteId ? `\n[[${noteId}|Исходная запись]]\n` : '');
      try { await writeExclusive(path, body); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    return `[[Attachments/Reminders/${attachment.targetId}|Напоминание]]`;
  }
  const {note} = await request<{note: {vaultPath?: string}}>('/api/v1/notes/' + attachment.targetId);
  const path = typeof note.vaultPath === 'string' && safeVaultMarkdownPath(note.vaultPath) &&
    !/[\[\]|#^]/.test(note.vaultPath) ? note.vaultPath.slice(0, -3) : attachment.targetId;
  return `[[${path}|${attachment.targetType === 'idea' ? 'Идея' : 'Исходная запись'}]]`;
}

export async function ingestAttachment(root: string, input: unknown, request: DesktopRequest) {
  const attachment = attachmentSchema.parse(input);
  const directory = await ensureVaultDirectory(root, 'Attachments');
  const originalExtension = extname(attachment.filename).toLowerCase();
  const extension = safeExtensions.has(originalExtension) ? originalExtension : '.bin';
  const filename = attachment.id + extension;
  let filePath = 'Attachments/' + filename;
  const original = await writeAttachment(directory, filename, attachment, request);
  if (!original) {
    const conflicts = await ensureVaultDirectory(root, 'Attachments/Conflicts');
    const copy = attachment.id + '-' + attachment.sha256 + extension;
    if (!await writeAttachment(conflicts, copy, attachment, request)) {
      throw new Error('Файл вложения и его конфликтная копия уже содержат другие данные.');
    }
    filePath = 'Attachments/Conflicts/' + copy;
  }

  const links = await ensureVaultDirectory(root, `Attachments/Links/${attachment.targetType}/${attachment.targetId}`);
  const target = await targetLink(root, attachment, request);
  const metadata = {
    attachment_id: attachment.id, target_type: attachment.targetType, target_id: attachment.targetId,
    filename: attachment.filename, mime_type: attachment.mimeType, sha256: attachment.sha256,
  };
  const frontmatter = Object.entries(metadata).map(([field, value]) => field + ': ' + JSON.stringify(value)).join('\n');
  const content = `---\n${frontmatter}\n---\n\n[[${filePath}|Открыть файл]]\n\n${target}\n`;
  const names = [attachment.id + '.md', attachment.id + '-' + createHash('sha256').update(content).digest('hex') + '.md'];
  for (const name of names) {
    const path = join(links, name);
    try { await writeExclusive(path, content); return; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    if (await readRegular(path) === content) return;
  }
  throw new Error('Ссылка на вложение и её конфликтная копия уже содержат другие данные.');
}
