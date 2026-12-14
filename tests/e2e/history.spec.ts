import {test, expect, type Page} from '@playwright/test';

test.use({serviceWorkers:'block'});

const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const rawId='01234567-89ab-4cde-8abc-0123456789ab';
const now=Date.parse('2026-03-20T08:00:00Z');
const note=(id:string,title:string,text:string)=>({id,title,text,updatedAt:now,createdAt:now});

async function setup(page:Page) {
  let failed=false, extra=false;
  const calls:string[]=[];
  const writes:string[]=[];
  await page.route('**/api/**',async route=>{
    const req=route.request(), url=new URL(req.url());
    if(!url.pathname.startsWith('/api/local-history/')) {
      if(req.method()!=='GET')writes.push(req.postData()??'');
      // Общий сервер Playwright уже содержит записи предыдущих тестов.
      if(url.pathname==='/api/v1/sync') return route.fulfill({json:{events:[],hasMore:false,nextCursor:'0'}});
      if(url.pathname==='/api/v1/sync/ack') return route.fulfill({json:{ok:true}});
      return route.continue();
    }
    expect(req.method()).toBe('GET');
    expect(req.headers()['x-vt-history']).toBe('1');
    expect(url.search).toBe('');
    const source=url.pathname.split('/').at(-1)!;
    calls.push(source);
    if(failed && source==='notebook') return route.fulfill({status:502});
    const fixtures={
      library:{folders:[],notes:[
        {...note('a','Ответ агента','Подготовить черновик'),kind:'reply',updatedAt:now+5},
        ...(extra?[{...note('b','Новая заметка агента','Зайти за книгой'),updatedAt:now+10}]:[]),
      ]},
      local:{status:'ok',notes:[{...note('work.md','Рабочая запись','---\ntag: отчёт\n---\nРедакция на компьютере'),rawId,path:'Дела/work.md'}]},
      notebook:{status:'ok',notes:[
        {...note(rawId,'В путешествии','Ёж у ручья <img src=x>'),rawId},
        ...Array.from({length:60},(_,i)=>note('note-'+i,'Запись '+i,'Глава '+i)),
      ],reminders:[{id:'one',title:'Прежний срок',text:'Взять билет',status:'DONE',done:true,dueAt:now}]},
    };
    return route.fulfill({json:fixtures[source as keyof typeof fixtures]});
  });
  await page.goto('/');
  await expect(page.locator('.history-row').first()).toBeVisible();
  return {calls,writes,fail:()=>{failed=true;extra=true;},restore:()=>{failed=false;}};
}

test('Старый блокнот и агент видны на ПК, поиск находит другие версии без синхронизации',async({page})=>{
  const data=await setup(page);
  await button(page,'Заметки').click();
  await expect(page.locator('.browser-summary')).toContainText('62');
  const search=page.getByLabel('Поиск по заметкам');
  await search.fill('Глава 59');
  await expect(page.locator('.note-row')).toHaveCount(1);
  await search.fill('еж у');
  await expect(page.locator('.note-row mark')).toHaveText('Ёж у');
  await page.locator('.note-row').click();
  await expect(page.locator('dialog .raw-text')).toHaveText('Ёж у ручья <img src=x>');
  await expect(page.locator('dialog img, dialog .primary')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await search.clear();
  await page.getByLabel('Источник записей').selectOption('library');
  await expect(page.locator('.note-row')).toHaveCount(1);
  await expect(page.locator('.note-row')).toContainText('Ответ агента');
  data.fail();
  await button(page,'Обновить записи').click();
  await expect(page.locator('.history-warning')).toContainText('Старый блокнот');
  await expect(page.locator('.note-row')).toHaveCount(2);
  await page.getByLabel('Источник записей').selectOption('all');
  await expect(page.locator('.browser-summary')).toContainText('63');
  data.restore();
  await button(page,'Обновить записи').click();
  await expect(page.locator('.history-warning')).toHaveCount(0);
  await page.keyboard.press('Control+k');
  await page.getByLabel('Поиск по заметкам').fill('черновик');
  await expect(page.locator('.note-row')).toHaveCount(1);
  expect(data.calls.filter(s=>s==='notebook')).toHaveLength(3);
  expect(data.writes.join('')).not.toMatch(/черновик|Глава 59|отчёт/);
  const counts=await page.evaluate(async()=>{
    const db=await new Promise<IDBDatabase>(resolve=>{
      const open=indexedDB.open('vault-terminal');open.onsuccess=()=>resolve(open.result);
    });
    try {
      return await Promise.all(['notes','queue','reminders'].map(name=>new Promise<number>(resolve=>{
        const count=db.transaction(name).objectStore(name).count();count.onsuccess=()=>resolve(count.result);
      })));
    } finally {db.close();}
  });
  expect(counts).toEqual([0,0,0]);
});

test('Телефон: смена версии, исходный Markdown и старые напоминания без повторной доставки',async({page})=>{
  await page.setViewportSize({width:320,height:640});
  await setup(page);
  const nav=page.getByRole('navigation',{name:'Быстрый переход'});
  await nav.getByText('Входящие').click();
  await page.getByLabel('Поиск во входящих').fill('путешествии');
  await page.locator('.note-row').click();
  const version=page.getByLabel('Версия записи');
  await expect(version).toHaveValue('1');
  await version.selectOption('0');
  await expect(page.locator('dialog h3')).toHaveText('Рабочая запись');
  await page.getByText('Оригинал с метаданными').click();
  await expect(page.locator('dialog details pre')).toContainText('tag: отчёт');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await button(page,'Закрыть').click();
  await nav.getByText('Напоминания').click();
  await page.getByText('Старые напоминания · 1').click();
  await page.getByLabel('Поиск по старым напоминаниям').fill('билет');
  await page.locator('.old-reminders .note-row').click();
  await expect(page.locator('.history-due')).toContainText('Выполнено');
  await expect(page.locator('.reminder-card')).toHaveCount(0);
});
