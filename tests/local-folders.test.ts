import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { localHistoryRoutes } from '../apps/server/src/localHistory';

it('отдаёт только начальную раскладку локальной установки без доступа к записям',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'vt-test-'));
  const file=join(dir,'initial-folders.json');
  const env={VT_LOCAL_LAUNCH:'1',VT_NOTES_BRIDGE:'1',HOST:'127.0.0.1',PORT:'5189',
    NODE_ENV:'development',DATABASE_PATH:join(dir,'db.sqlite')};
  const read=vi.fn<typeof fetch>();
  const app=localHistoryRoutes(env,read)!;
  const host='127.0.0.1:5189',url='http://'+host+'/api/local-history/folders';
  const headers={host,'X-VT-History':'1'};
  const id=randomUUID();
  const data={folders:[{id,name:'Дела'}],assignments:{['e'.repeat(64)]:id}};
  try {
    expect((await app.request(url,{headers})).status).toBe(204);
    await writeFile(file,JSON.stringify(data));
    const response=await app.request(url,{headers});
    expect(await response.json()).toEqual(data);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect((await app.request(url,{headers:{host}})).status).toBe(403);
    expect((await app.request(url,{headers:{...headers,origin:'https://example.org'}})).status).toBe(403);
    expect((await app.request(url+'?other=1',{headers})).status).toBe(403);
    for(const method of ['HEAD','PUT','DELETE','POST']) expect((await app.request(url,{headers,method})).status).toBe(405);
    for(const bad of [{...data,extra:'private'}, {...data,assignments:{'private.md':id}},{...data,folders:[{id,name:'test',text:'private'}]}]) {
      await writeFile(file,JSON.stringify(bad));
      const error=await app.request(url,{headers});
      expect(error.status).toBe(500);
      expect(await error.text()).not.toContain('private');
    }
    expect(read).not.toHaveBeenCalled();
  } finally {await rm(file,{force:true});await rm(dir,{recursive:true});}
});
