import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { attachmentInputSchema, attachmentSchema, ATTACHMENT_CHUNK_BYTES, type Attachment, type AttachmentChunk, type AttachmentChunkReceipt, type AttachmentInput, type AttachmentPage } from '../../../packages/shared/src/index';
import { db, type VaultDB } from './db';
import { chunkCount, fileChunk, digestBytes, fromBase64, toBase64, type StoredAttachment } from './fileData';
import { api, ApiError } from './sync';

function manifestOf(file:AttachmentInput):AttachmentInput {
  const {id,targetId,targetType,filename,mimeType,size,sha256,clientCreatedAt}=file;
  return {id,targetId,targetType,filename,mimeType,size,sha256,clientCreatedAt};
}
function matchesManifest(a:AttachmentInput,b:AttachmentInput) {
  return (Object.keys(manifestOf(a)) as (keyof AttachmentInput)[]).every(k=>a[k]===b[k]);
}

async function upload(file:StoredAttachment,database:VaultDB,fetcher:typeof fetch) {
  const item=await database.fileBlobs.get(file.id);
  if (!item || item.blob.size!==file.size) throw new Error('Локальное вложение недоступно');
  const path='/api/v1/attachments/'+file.id;
  const count=chunkCount(file.size);
  async function sendChunk(index:number) {
    const bytes=new Uint8Array(await fileChunk(item!.blob,index).arrayBuffer());
    const sha256=digestBytes(bytes);
    const ack=await api<AttachmentChunkReceipt>(path+'/chunks/'+index,{method:'PUT',body:JSON.stringify({sha256,data:toBase64(bytes)})},database,fetcher);
    if(ack.id!==file.id || ack.index!==index || ack.sha256!==sha256) throw new Error('Сервер не подтвердил часть вложения');
  }
  for(let i=file.uploadedChunks??0;i<count;i++) {
    await sendChunk(i);
    await database.attachments.update(file.id,{uploadedChunks:i+1});
  }
  const input=manifestOf(file);
  const commit=()=>api<{attachment:Attachment}>(path,{method:'PUT',body:JSON.stringify(input)},database,fetcher);
  let result;
  try { result=await commit(); }
  catch(e) {
    const missing=e instanceof ApiError && e.status===409 ? (e.current as {missingChunks?:unknown})?.missingChunks : undefined;
    if(!Array.isArray(missing) || !missing.length || missing.length>count || !missing.every(i=>Number.isInteger(i)&&i>=0&&i<count)) throw e;
    for(const i of new Set<number>(missing)) await sendChunk(i);
    result=await commit();
  }
  const ack=attachmentSchema.parse(result.attachment);
  if(!matchesManifest(ack,input)) throw new Error('Сервер не подтвердил сохранение вложения');
  await database.attachments.update(file.id,{transfer:'synced',lastError:undefined,nextAttemptAt:undefined});
}

export async function syncAttachments(database:VaultDB,fetcher:typeof fetch,serverUrl:string,force:boolean) {
  let firstError:string|undefined;
  const pending=await database.attachments.where('transfer').equals('pending').toArray();
  for(const file of pending) {
    if(!force && (file.nextAttemptAt??0)>Date.now()) continue;
    if(await database.queue.where('entityId').equals(file.targetId).count()) continue;
    try { await upload(file,database,fetcher); }
    catch(e) {
      const message=e instanceof Error?e.message:'Сбой передачи файла';
      await database.attachments.update(file.id,{lastError:message,nextAttemptAt:Date.now()+30000});
      firstError??=message;
      if(!(e instanceof ApiError) || [401,429,503].includes(e.status)) break;
    }
  }
  const cursorKey='attachmentCursor:'+serverUrl;
  let cursor=String((await database.meta.get(cursorKey))?.value??'0');
  for (;;) {
    let page:AttachmentPage;
    try { page=await api<AttachmentPage>('/api/v1/attachments?cursor='+encodeURIComponent(cursor),{},database,fetcher); }
    catch(e) { if(e instanceof ApiError && e.status===404 && !pending.length) break; throw e; }
    if(!Array.isArray(page.attachments) || !/^\d+$/.test(page.nextCursor) || BigInt(page.nextCursor)<BigInt(cursor) || (page.hasMore&&page.nextCursor===cursor)) throw new Error('Некорректная страница вложений');
    await database.transaction('rw',database.attachments,database.meta,async()=>{
      for(const row of page.attachments) {
        const remote=attachmentSchema.parse(row);
        const old=await database.attachments.get(remote.id);
        if(old && !matchesManifest(old,remote)) throw new Error('Обнаружены разные файлы с одним идентификатором');
        if(!old) await database.attachments.add({...manifestOf(remote),transfer:'remote'});
      }
      await database.meta.put({key:cursorKey,value:page.nextCursor});
    });
    if(!page.hasMore) break;
    cursor=page.nextCursor;
  }
  return firstError;
}

export async function getFileBlob(file:StoredAttachment,database=db,fetcher:typeof fetch=fetch):Promise<Blob> {
  const cached=await database.fileBlobs.get(file.id);
  if(cached) return cached.blob;
  attachmentInputSchema.parse(manifestOf(file));
  const parts:Blob[]=[];
  const hash=sha256.create();
  for(let i=0;i<chunkCount(file.size);i++) {
    const chunk=await api<AttachmentChunk>('/api/v1/attachments/'+file.id+'/chunks/'+i,{},database,fetcher);
    const bytes=fromBase64(chunk.data);
    if(chunk.id!==file.id || chunk.index!==i || bytes.length!==Math.min(ATTACHMENT_CHUNK_BYTES,file.size-i*ATTACHMENT_CHUNK_BYTES) || digestBytes(bytes)!==chunk.sha256) throw new Error('Не удалось проверить часть вложения');
    hash.update(bytes);
    parts.push(new Blob([bytes]));
  }
  if(bytesToHex(hash.digest())!==file.sha256) throw new Error('Контрольная сумма файла не совпала');
  const blob=new Blob(parts,{type:file.mimeType});
  await database.transaction('rw',database.fileBlobs,database.attachments,async()=>{
    await database.fileBlobs.put({id:file.id,blob});
    await database.attachments.update(file.id,{transfer:'synced'});
  });
  return blob;
}
