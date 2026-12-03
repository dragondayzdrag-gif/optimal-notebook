import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { ATTACHMENT_CHUNK_BYTES, MAX_ATTACHMENT_BYTES, attachmentInputSchema, type AttachmentInput } from '../../../packages/shared/src/index';

export interface FileEntry {
  manifest: AttachmentInput;
  blob: Blob;
}
export interface StoredAttachment extends AttachmentInput {
  transfer: 'pending' | 'synced' | 'remote';
  uploadedChunks?: number;
  lastError?: string;
  nextAttemptAt?: number;
}
export const chunkCount = (size:number) => Math.ceil(size / ATTACHMENT_CHUNK_BYTES);
export const fileChunk = (blob:Blob, index:number) => blob.slice(index * ATTACHMENT_CHUNK_BYTES, (index + 1) * ATTACHMENT_CHUNK_BYTES);
export const digestBytes = (bytes: Uint8Array) => bytesToHex(sha256(bytes));

export function toBase64(bytes:Uint8Array) {
  const native=bytes as Uint8Array & {toBase64?:()=>string};
  if(native.toBase64) return native.toBase64();
  let binary = '';
  for (let offset=0; offset<bytes.length; offset+=8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset+8192));
  }
  return btoa(binary);
}
export function fromBase64(encoded:string) {
  const typed=Uint8Array as Uint8ArrayConstructor & {fromBase64?:(value:string)=>Uint8Array<ArrayBuffer>};
  if(typed.fromBase64) return typed.fromBase64(encoded);
  const binary=atob(encoded), bytes=new Uint8Array(binary.length);
  for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i);
  return bytes;
}
export async function blobDigest(blob:Blob) {
  const hash = sha256.create();
  for (let i=0; i<chunkCount(blob.size); i++) {
    hash.update(new Uint8Array(await fileChunk(blob,i).arrayBuffer()));
  }
  return bytesToHex(hash.digest());
}
export async function prepareFiles(files: File[], targetType:AttachmentInput['targetType'], targetId:string):Promise<FileEntry[]> {
  const entries:FileEntry[] = [];
  for (const file of files) {
    if (file.size > MAX_ATTACHMENT_BYTES) throw new Error('Файл превышает лимит 128 МиБ: '+file.name);
    const filename=file.name.replace(/[\\/\u0000-\u001f\u007f]/g,'_').trim();
    if (!filename || filename === '.' || filename === '..' || filename.length > 255) throw new Error('Выберите файл с допустимым именем до 255 символов');
    const mimeType = (file.type || '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
    entries.push({ blob:file, manifest:attachmentInputSchema.parse({
      id:crypto.randomUUID(), targetId, targetType, filename, mimeType, size:file.size,
      sha256:await blobDigest(file), clientCreatedAt:new Date().toISOString(),
    }) });
  }
  return entries;
}
