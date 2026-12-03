import { Capacitor } from '@capacitor/core';
import {chunkCount,fileChunk,toBase64} from './fileData';

export const isNativeAndroid = () => Capacitor.getPlatform() === 'android';

export async function exportNativeJson(name: string, json: string) {
  const { Directory, Encoding, Filesystem } = await import('@capacitor/filesystem');
  const file = {
    path: `VaultTerminal/${name.replace(/\.json$/i, '')}-${crypto.randomUUID()}.json`,
    directory: Directory.Documents,
    encoding: Encoding.UTF8,
  };
  const result = await Filesystem.writeFile({ ...file, data: json, recursive: true });
  const saved = await Filesystem.readFile(file);
  if (saved.data !== json) {
    throw new Error('Содержимое файла не совпало с экспортом. Повторите сохранение.');
  }
  try {
    const { Share } = await import('@capacitor/share');
    if ((await Share.canShare()).value) {
      await Share.share({ title: 'Экспорт Vault Terminal', files: [result.uri] });
    }
  } catch {
    // Файл уже проверен. Отмена или сбой меню отправки не затрагивают копию.
  }
  return result.uri;
}

export async function saveNativeAttachment(filename:string,blob:Blob) {
  const {Directory,Filesystem}=await import('@capacitor/filesystem');
  const {Share}=await import('@capacitor/share');
  const safeName=filename.replace(/[<>:"/\\|?*\p{Cc}]/gu,'_').replace(/[. ]+$/,'').slice(-155)||'file';
  const options={directory:Directory.Cache,path:'shared/'+crypto.randomUUID()+'/'+safeName};
  const {uri}=await Filesystem.writeFile({...options,data:'',recursive:true});
  for(let i=0;i<chunkCount(blob.size);i++){
    const data=toBase64(new Uint8Array(await fileChunk(blob,i).arrayBuffer()));
    await Filesystem.appendFile({...options,data});
  }
  if((await Filesystem.stat(options)).size!==blob.size) throw new Error('Файл записан не полностью');
  await Share.share({title:filename,files:[uri]});
}
