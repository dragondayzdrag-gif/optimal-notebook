import {expect,it} from 'vitest';
import {createCipheriv,randomBytes} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compare,keyFrom,restore,seal} from '../apps/desktop-sync/src/backup';

it('возвращает исходные байты, каталоги и имена, исключая настройки и ключи',async()=>{
  const base=await mkdtemp(join(tmpdir(),'vault-test-'));
  const root=join(base,'vault'), dest=join(base,'копия'), key=randomBytes(32);
  try {
    await mkdir(root);await mkdir(join(root,'Пустая'));await mkdir(join(root,'.obsidian'));
    await writeFile(join(root,'secret.key'),key);
    await writeFile(join(root,'План.md'),'# Ёж\r\n');
    const binary=Buffer.from([255,0,1,2]);
    await writeFile(join(root,'рисунок.png'),binary);
    await expect(keyFrom(join(root,'secret.key'),root)).rejects.toThrow();
    const shot=await seal(root,key);
    expect(shot.files).toBe(2);
    expect(shot.excluded).toBe(2);
    await expect(restore(shot.data,randomBytes(32),dest)).rejects.toThrow();
    const broken=Buffer.from(shot.data);broken[40]^=1;
    await expect(restore(broken,key,dest)).rejects.toThrow();
    await restore(shot.data,key,dest);
    expect(await readdir(join(dest,'Пустая'))).toEqual([]);
    expect(await readFile(join(dest,'План.md'),'utf8')).toBe('# Ёж\r\n');
    expect(await readFile(join(dest,'рисунок.png'))).toEqual(binary);
    await expect(restore(shot.data,key,dest)).rejects.toThrow();
    await compare(shot.data,key,dest);
    await writeFile(join(dest,'План.md'),'изменено');
    await expect(compare(shot.data,key,dest)).rejects.toThrow();
  } finally {await rm(base,{recursive:true,force:true});}
},30000);

it('отклоняет недопустимые имена до создания папки даже при правильном ключе',async()=>{
  const base=await mkdtemp(join(tmpdir(),'vault-test-'));
  const key=randomBytes(32),magic=Buffer.from('ALB1');
  try {
    for(const path of ['../out','a\\b','NUL.txt','x:stream','.obsidian','x.','/abs']) {
      const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(magic);
      const bytes=Buffer.concat([cipher.update(gzipSync(JSON.stringify([{path}]))),cipher.final()]);
      const data=Buffer.concat([magic,iv,cipher.getAuthTag(),bytes]);
      await expect(restore(data,key,join(base,'out'))).rejects.toThrow();
      expect(await readdir(base)).toEqual([]);
    }
  } finally {await rm(base,{recursive:true});}
});
