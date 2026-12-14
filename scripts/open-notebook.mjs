import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const port = '5189';
const origin = 'http://' + host + ':' + port;
const data = join(process.env.LOCALAPPDATA, 'VaultTerminal');
const index = 'dist/web/index.html';
const server = 'dist/server.mjs';

const pidFile = join(data, 'server.pid');
const shell = join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
const notesSetting=join(data,'autolive-notes.path');

function startNotes() {
  // Только заранее выбранный скрипт соседнего приложения, без передачи настроек сервера.
  const helper=resolve('..','AutoLiveNotes','Start-AutoLiveNotes.ps1');
  if(readFileSync(notesSetting,'utf8').trim()!==helper || !existsSync(helper)) return false;
  const env={AUTOLIVE_NOTES_PORT:'4388'};
  for(const name of ['SystemRoot','SystemDrive','WINDIR','TEMP','TMP','PATH','PATHEXT','USERPROFILE',
    'LOCALAPPDATA','APPDATA','ProgramFiles','ProgramFiles(x86)','ProgramData','COMSPEC']) {
    if(process.env[name]) env[name]=process.env[name];
  }
  // Скрипт проверяет владельца порта и открывает только один сервер без окна браузера.
  return spawnSync(shell,['-NoProfile','-NonInteractive','-File',helper,'-NoBrowser','-Desktop'],
    {env,windowsHide:true,stdio:'ignore',timeout:45000}).status===0;
}

function outdated() {
  if (!existsSync(server) || !existsSync(index) || !readFileSync(server,'utf8').includes('VT_LOCAL_LAUNCH')) return true;
  const built = Math.min(statSync(index).mtimeMs,statSync(server).mtimeMs);
  const files = ['package.json','vite.config.ts','scripts/build.ts','apps/web/index.html'];
  for (const dir of ['apps/web/src','apps/web/public','apps/server/src','packages']) {
    files.push(...readdirSync(dir,{recursive:true}).map(name=>join(dir,name)));
  }
  return files.some(file=>statSync(file).mtimeMs>built);
}
if (outdated()) {
  const build = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/build.ts'],
    {stdio: 'inherit', windowsHide: true});
  if (build.status !== 0) throw new Error('Не удалось собрать блокнот. Проверьте установку зависимостей.');
}
const html = readFileSync(index, 'utf8');

async function ready() {
  const get = path => fetch(origin + path, {redirect:'error', signal:AbortSignal.timeout(1200)});
  try {
    const health = await get('/api/health');
    if (!health.ok) return false;
    const status = await health.json();
    if (!status.ok || status.protocolVersion !== '1' || status.authRequired !== false || status.attachmentVersion !== 1) return false;
    const page = await get('/');
    return page.ok && (await page.text()) === html;
  } catch { return false; }
}

const listener=spawnSync(shell,['-NoProfile','-Command',
  "(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 5189 -State Listen -ErrorAction SilentlyContinue).OwningProcess"],
  {encoding:'utf8',windowsHide:true}).stdout?.trim();
if (listener && (!existsSync(pidFile) || readFileSync(pidFile,'utf8')!==listener)) {
  throw new Error('Порт 5189 занят другим процессом.');
}
const configured=existsSync(notesSetting);
let connected=false;
if(configured) {
  try { connected=startNotes(); } catch { /* Собственные записи доступны и без источников. */ }
}
if (!listener) {
  mkdirSync(data, {recursive:true});
  // Локальный запуск не берёт серверные ключи и адреса из .env проекта.
  const child = spawn(process.execPath, [server], {
    windowsHide:true, detached:true, stdio:'ignore',
    env:{
      SystemRoot:process.env.SystemRoot, TEMP:process.env.TEMP, TMP:process.env.TMP,
      HOST:host, PORT:port, WEB_ORIGIN:origin, NODE_ENV:'development', VT_LOCAL_LAUNCH:'1',
      VT_NOTES_BRIDGE:connected?'1':'0',
      DATABASE_PATH:join(data,'notebook.sqlite'),
    },
  });
  child.unref();
  for (let attempt=0; attempt<60; attempt++) {
    await delay(150);
    if (child.exitCode !== null) throw new Error('Локальный сервер не запустился.');
    if (await ready()) {
      writeFileSync(pidFile,String(child.pid));
      break;
    }
  }
}
if (!await ready()) throw new Error('Не удалось открыть блокнот. Проверьте, свободен ли порт 5189.');
// Работающий процесс сохраняет режим, выбранный при старте. HEAD не читает записи.
if (listener) {
  const probe=await fetch(origin+'/api/local-history/library',{
    method:'HEAD',redirect:'error',signal:AbortSignal.timeout(2500),
  }).catch(()=>null);
  const enabled=probe?.status===405 && probe.headers.get('allow')==='GET';
  if((!enabled && probe?.status!==404) || enabled!==connected) {
    const text='Изменилось подключение старого блокнота. Сохраните черновики, завершите локальный сервер Vault Terminal и снова откройте ярлык.';
    spawnSync(shell,['-NoProfile','-Command',
      "Add-Type -AssemblyName System.Windows.Forms; [void][Windows.Forms.MessageBox]::Show($env:VT_NOTICE, 'Vault Terminal')"],
      {env:{...process.env,VT_NOTICE:text},windowsHide:true});
    throw new Error(text);
  }
}
const opened = spawnSync(shell, ['-NoProfile','-Command','Start-Process -FilePath $env:VT_OPEN_URL'],
  {env:{...process.env,VT_OPEN_URL:origin+(configured&&!connected?'/#history-error':'')}, windowsHide:true});
if (opened.status !== 0) throw new Error('Не удалось открыть браузер.');
