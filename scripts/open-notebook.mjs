import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const port = '5189';
const origin = 'http://' + host + ':' + port;
const data = join(process.env.LOCALAPPDATA, 'VaultTerminal');
const index = 'dist/web/index.html';
const server = 'dist/server.mjs';

const pidFile = join(data, 'server.pid');
const shell = join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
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
if (!listener) {
  mkdirSync(data, {recursive:true});
  // Локальный запуск не берёт серверные ключи и адреса из .env проекта.
  const child = spawn(process.execPath, [server], {
    windowsHide:true, detached:true, stdio:'ignore',
    env:{
      SystemRoot:process.env.SystemRoot, TEMP:process.env.TEMP, TMP:process.env.TMP,
      HOST:host, PORT:port, WEB_ORIGIN:origin, NODE_ENV:'development', VT_LOCAL_LAUNCH:'1',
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
const opened = spawnSync(shell, ['-NoProfile','-Command','Start-Process -FilePath $env:VT_OPEN_URL'],
  {env:{...process.env,VT_OPEN_URL:origin}, windowsHide:true});
if (opened.status !== 0) throw new Error('Не удалось открыть браузер.');
