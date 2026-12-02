import {createCipheriv, createDecipheriv, createHash, randomBytes} from 'node:crypto';
import {gzipSync, gunzipSync} from 'node:zlib';
import {constants} from 'node:fs';
import {lstat, mkdir, open, readdir, realpath, readFile, utimes} from 'node:fs/promises';
import {basename, dirname, isAbsolute, join, parse, relative, resolve, sep} from 'node:path';
import {execFileSync} from 'node:child_process';

const magic = Buffer.from('ALB1');
export const maxEnvelope = 350 * 1024;
const maxBytes = 16 * 1024 * 1024;
const maxJson = 32 * 1024 * 1024;
const maxEntries = 5000;
type Entry = {path:string; data?:string; modified?:number; hash?:string};
export const hash = (b:Buffer) => createHash('sha256').update(b).digest('hex');

export class BackupError extends Error {}
function check(ok:unknown, message='Повреждённая копия или недопустимый путь.'):asserts ok {
  if (!ok) throw new BackupError(message);
}
function blocked(name:string) {
  return name.startsWith('.') || /^(node_modules|cache|caches|temp|tmp|keychain|credentials|secrets?|tokens?)(\.|$)/i.test(name)
    || /(?:~|\.(env|key|pem|pfx|p12|kdbx|keystore|tmp|temp|swp|log))$/i.test(name);
}
function validateName(name:string) {
  check(name.length && name.length<=255 && !blocked(name) && !/[<>:"/\\|?*\x00-\x1f\uFFFD]/.test(name)
    && !/[ .]$/.test(name) && !/^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name));
}
async function trusted(path:string) {
  check(isAbsolute(path) && !/^[/\\]{2}/.test(path) && !path.split(/[\\/]/).includes('..'));
  const clean=resolve(path);
  check(clean!==parse(clean).root);
  for(let p=clean;p!==dirname(p);p=dirname(p)) {
    check(!(await lstat(p)).isSymbolicLink() && relative(p,await realpath(p))==='');
  }
  return clean;
}
export async function keyFrom(path:string, outside?:string) {
  const actual=await trusted(path);
  if(outside) {
    const rel=relative(resolve(outside),actual);
    check(isAbsolute(rel)||rel.startsWith('..'+sep),'Ключ должен находиться вне хранилища.');
  }
  const meta=await lstat(actual);
  check(meta.isFile() && meta.size===32 && meta.nlink===1,'Требуется файл ключа из 32 байт.');
  return readFile(actual);
}

// Node не показывает атрибуты Hidden и System. Один обход без переходов
// по точкам повторной обработки. Путь передаётся как данные, не как команда.
function hiddenPaths(root:string) {
  if(process.platform!=='win32') return new Set<string>();
  const ps=join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const script=[
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
    "$q=[Collections.Generic.Stack[string]]::new(); $q.Push($env:BACKUP_ROOT); $n=0",
    "while($q.Count){foreach($e in ([IO.DirectoryInfo]::new($q.Pop())).EnumerateFileSystemInfos()){",
    "if(++$n -gt 20000){throw 'limit'}",
    "if($e.Name.StartsWith('.') -or ($e.Attributes -band 1030)){[Console]::WriteLine($e.FullName)}",
    "elseif(($e.Attributes -band 16) -and $e.Name -notmatch '^(node_modules|cache|caches|temp|tmp|keychain|credentials|secrets?|tokens?)(\\.|$)'){$q.Push($e.FullName)}",
    "}}"
  ].join('\n');
  const result=execFileSync(ps,['-NoProfile','-NonInteractive','-Command',script],{
    env:{SystemRoot:process.env.SystemRoot,BACKUP_ROOT:root},windowsHide:true,
    maxBuffer:4*1024*1024,timeout:30000,encoding:'utf8',stdio:['ignore','pipe','pipe']
  });
  return new Set(result.split(/\r?\n/));
}
function checkPath(path:string, seen:Map<string,Entry>) {
  check(typeof path==='string'&&path.length<=512);
  const names=path.split('/');
  check(names.length<=32);
  names.forEach(validateName);
  const normalized=path.normalize('NFC').toLowerCase();
  check(!seen.has(normalized));
  if(names.length>1) {
    const parent=path.slice(0,path.lastIndexOf('/'));
    const entry=seen.get(parent.normalize('NFC').toLowerCase());
    check(entry && entry.path===parent && entry.data===undefined);
  }
  return normalized;
}
async function scan(root:string) {
  root=await trusted(root);
  const hidden=hiddenPaths(root), entries=new Map<string,Entry>();
  let bytes=0,files=0,excluded=0;
  async function walk(parent:string) {
    const dir=join(root,parent);
    check(relative(dir,await realpath(dir))==='');
    for(const name of (await readdir(dir)).sort()) {
      const path=parent?parent+'/'+name:name, full=join(dir,name);
      if(blocked(name)||hidden.has(full)){excluded++;continue;}
      const meta=await lstat(full,{bigint:true});
      if(meta.isSymbolicLink() || (!meta.isDirectory()&&(!meta.isFile()||meta.nlink!==1n))){
        excluded++;continue;
      }
      check(relative(full,await realpath(full))==='');
      check(entries.size<maxEntries,'Слишком много файлов или папок.');
      const entry:Entry={path};
      entries.set(checkPath(path,entries),entry);
      if(meta.isDirectory()){await walk(path);continue;}
      bytes+=Number(meta.size);
      check(bytes<=maxBytes,'Общий размер файлов превышает 16 МиБ.');
      const file=await open(full,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
      try {
        const stat=await file.stat({bigint:true});
        check(stat.isFile()&&stat.nlink===1n&&stat.dev===meta.dev&&stat.ino===meta.ino&&stat.size===meta.size);
        const content=Buffer.alloc(Number(meta.size));
        for(let offset=0;offset<content.length;){
          const {bytesRead}=await file.read(content,offset,content.length-offset,offset);
          check(bytesRead>0);offset+=bytesRead;
        }
        const after=await file.stat({bigint:true});
        check(after.mtimeNs===meta.mtimeNs && after.size===meta.size,'Файл изменился во время чтения. Повторите.');
        entry.data=content.toString('base64');
        entry.modified=Number(meta.mtimeMs);
        entry.hash=hash(content);
        files++;
      } finally {await file.close();}
    }
  }
  await walk('');
  check(files>0,'Нет доступных файлов для копирования.');
  return {entries:[...entries.values()],files,bytes,excluded};
}

export async function seal(root:string,key:Buffer) {
  check(key.length===32);
  const {entries,...stats}=await scan(root);
  const raw=Buffer.from(JSON.stringify(entries));
  check(raw.length<=maxJson);
  const compressed=gzipSync(raw);
  check(compressed.length+32<=maxEnvelope,'Сжатая копия превышает 350 КиБ. Данные не отправлены.');
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(magic);
  const encrypted=Buffer.concat([cipher.update(compressed),cipher.final()]);
  const data=Buffer.concat([magic,iv,cipher.getAuthTag(),encrypted]);
  return {data,...stats};
}

function decode(data:Buffer,key:Buffer) {
  check(key.length===32&&data.length>32&&data.length<=maxEnvelope&&data.subarray(0,4).equals(magic));
  const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(4,16));
  decipher.setAAD(magic);
  decipher.setAuthTag(data.subarray(16,32));
  let encoded:Buffer;
  try {encoded=Buffer.concat([decipher.update(data.subarray(32)),decipher.final()]);}
  catch {throw new BackupError('Ключ не подходит или копия повреждена.');}
  const entries:Entry[]=JSON.parse(gunzipSync(encoded,{maxOutputLength:maxJson}).toString('utf8'));
  check(Array.isArray(entries)&&entries.length<=maxEntries);
  const seen=new Map<string,Entry>();
  let files=0,bytes=0;
  for(const e of entries) {
    check(e && typeof e==='object');
    seen.set(checkPath(e.path,seen),e);
    if(e.data===undefined){check(e.hash===undefined&&e.modified===undefined);continue;}
    check(typeof e.data==='string'&&Number.isSafeInteger(e.modified)&&Number.isFinite(+new Date(e.modified!)));
    const content=Buffer.from(e.data,'base64');
    bytes+=content.length;files++;
    check(bytes<=maxBytes && content.toString('base64')===e.data && hash(content)===e.hash);
  }
  check(files>0);
  return {entries,files,bytes};
}

export async function compare(data:Buffer,key:Buffer,root:string) {
  const expected=decode(data,key), actual=await scan(root);
  check(actual.entries.length===expected.entries.length && actual.entries.every((e,i)=>
    e.path===expected.entries[i].path && e.hash===expected.entries[i].hash),
    'Состав или содержимое файлов отличается от копии.');
  return {files:actual.files,bytes:actual.bytes,excluded:actual.excluded};
}

export async function restore(data:Buffer,key:Buffer,dest:string) {
  const {entries,files,bytes}=decode(data,key);
  check(isAbsolute(dest)&&!dest.split(/[\\/]/).includes('..'));
  validateName(basename(dest));
  await trusted(dirname(dest));
  await mkdir(dest,{mode:0o700}); // Существующая папка приводит к отказу.
  try {
    for(const e of entries) {
      const full=join(dest,e.path);
      check(relative(dirname(full),await realpath(dirname(full)))==='');
      if(e.data===undefined){await mkdir(full,{mode:0o700});continue;}
      const file=await open(full,'wx',0o600);
      try {
        await file.writeFile(Buffer.from(e.data,'base64'));
        await file.sync();
      } finally {await file.close();}
      await utimes(full,new Date(),new Date(e.modified!));
      check(hash(await readFile(full))===e.hash);
    }
  } catch {throw new BackupError('Восстановление прервано. Новая папка может быть неполной. Для повтора выберите другую папку.');}
  return {files,bytes};
}
