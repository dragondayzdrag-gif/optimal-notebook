import {readFile} from 'node:fs/promises';
import {parseArgs,parseEnv} from 'node:util';
import {join} from 'node:path';
import {z} from 'zod';
import {APP_VERSION,idSchema,PROTOCOL_VERSION} from '../../../packages/shared/src/index';
import {BackupError,compare,hash,keyFrom,maxEnvelope,restore,seal} from './backup';

const digest=z.string().regex(/^[a-f0-9]{64}$/);
const list=z.object({backups:z.array(z.object({
  id:digest,createdAt:z.iso.datetime({offset:true}),size:z.number().int().min(33).max(maxEnvelope)
})).max(100)});

async function connect() {
  const env=parseEnv(await readFile('.env','utf8'));
  const url=new URL(env.SERVER_URL!);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/')
    throw new BackupError('Укажите доверенный HTTPS-сервер в SERVER_URL.');
  const id=idSchema.parse(env.DESKTOP_DEVICE_ID);
  const token=z.string().min(20).max(200).parse(env.DEVICE_TOKEN);
  async function request(route:string, data?:Buffer) {
    const health=route==='/api/health';
    const response=await fetch(new URL(route,url),{
      redirect:'error',signal:AbortSignal.timeout(30000),method:data?'PUT':'GET',
      headers:health?{}:{'X-Device-Id':id,'X-App-Version':APP_VERSION,'X-Protocol-Version':PROTOCOL_VERSION,
        'Authorization':'Bearer '+token,...(data?{'Content-Type':'application/json'}:{})},
      body:data?JSON.stringify({data:data.toString('base64')}):undefined
    });
    if(!response.ok || !response.body) throw new BackupError('Сервер вернул HTTP '+response.status+'.');
    const reader=response.body.getReader(),chunks:Buffer[]=[];
    let size=0;
    while(true) {
      const {done,value}=await reader.read();
      if(done) break;
      size+=value.length;
      if(size>512*1024){await reader.cancel();throw new BackupError('Превышен размер ответа.');}
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  }
  const health=z.object({ok:z.literal(true),authRequired:z.literal(true),protocolVersion:z.literal(PROTOCOL_VERSION),backupVersion:z.literal(1)});
  if(!health.safeParse(await request('/api/health')).success)
    throw new BackupError('Сервер не поддерживает защищённые резервные копии.');
  const route='/api/v1/backups';
  async function download(id:string) {
    const record=z.object({id:z.literal(id),data:z.string()}).parse(await request(route+'/'+digest.parse(id)));
    const buf=Buffer.from(record.data,'base64');
    if(hash(buf)!==id||buf.toString('base64')!==record.data) throw new BackupError('Ответ не совпадает с выбранной копией.');
    return buf;
  }
  return {
    download,
    list:async()=>list.parse(await request(route)),
    upload:async(data:Buffer)=>{
      const id=hash(data);
      console.log('Идентификатор копии для проверки при обрыве связи: '+id);
      z.object({id:z.literal(id)}).parse(await request(route+'/'+id,data));
      return id;
    }
  };
}

async function main() {
  const {values:v,positionals}=parseArgs({allowPositionals:true,options:{
    key:{type:'string'},vault:{type:'string'},dest:{type:'string'},id:{type:'string'}
  }});
  const mode=positionals[0];
  if(positionals.length!==1||!['preview','upload','list','restore','verify'].includes(mode))
    throw new BackupError('Выберите preview, upload, list, restore или verify.');
  if(mode==='list'){console.log(JSON.stringify(await (await connect()).list()));return;}
  if(mode==='restore'?!v.dest:!v.vault)
    throw new BackupError('Нужен абсолютный путь --vault или новая папка --dest для восстановления.');
  const keyFile=v.key || (process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA,'AutoLive-Recovery','MyLive.key'));
  if(!keyFile) throw new BackupError('Укажите путь к ключу через --key.');
  const key=await keyFrom(keyFile,v.vault);
  try {
    if(mode==='preview'||mode==='upload') {
      const {data,...summary}=await seal(v.vault!,key);
      await compare(data,key,v.vault!);
      if(mode==='preview'){console.log(JSON.stringify({...summary,size:data.length}));return;}
      const server=await connect();
      const id=await server.upload(data);
      const result=await compare(await server.download(id),key,v.vault!);
      console.log(JSON.stringify({id,...result,verified:true}));
    } else {
      if(!digest.safeParse(v.id).success) throw new BackupError('Выберите --id из списка list.');
      const data=await (await connect()).download(v.id!);
      const summary=mode==='restore'?await restore(data,key,v.dest!):await compare(data,key,v.vault!);
      console.log(JSON.stringify({id:v.id,...summary,verified:true}));
    }
  } finally {key.fill(0);}
}
main().catch(error=>{
  console.error(error instanceof BackupError?error.message:
    'Операция не завершена. Проверьте доступ, ключ, настройки устройства и пути. Папка назначения должна быть новой.');
  process.exitCode=1;
});
