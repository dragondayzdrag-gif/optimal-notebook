import {test, expect, type Page} from '@playwright/test';

const mobile = (page:Page) => page.getByRole('navigation',{name:'Быстрый переход'});
const button = (page:Page,name:string) => page.getByRole('button',{name,exact:true});

test('Телефон: запись без прокрутки, навигация, фрагмент совпадения и архив',async({page,context})=>{
  await page.setViewportSize({width:320,height:640});
  await page.goto('/');
  const thought=page.getByLabel('Что сейчас в голове?');
  await expect(thought).toBeVisible();
  await context.setOffline(true);
  await expect(page.locator('.capture-panel input[type=file]')).toBeHidden();
  await expect(button(page,'Сохранить мысль')).toBeInViewport({ratio:1});
  await thought.fill('Незаконченная мысль');
  await mobile(page).getByText('Заметки').click();
  await mobile(page).getByText('Запись').click();
  await expect(thought).toHaveValue('Незаконченная мысль');
  await page.getByLabel('Название идеи').fill('Дорога к морю');
  await thought.fill('Пешком '.repeat(120)+'<img src=x> Прибой-309');
  await thought.press('Control+Enter');
  await expect(thought).toHaveValue('');
  await mobile(page).getByText('Входящие').click();
  const search=page.getByLabel('Поиск во входящих');
  await search.fill('  пРИбой-309  ');
  const row=page.locator('.note-row').filter({hasText:'Дорога к морю'});
  await expect(row.locator('mark')).toHaveText('Прибой-309');
  await expect(row.locator('img')).toHaveCount(0);
  await row.click();
  await button(page,'В архив').click();
  await expect(row).toHaveCount(0);
  await button(page,'Архив').click();
  await row.click();
  await button(page,'Вернуть').click();
  await button(page,'Все').click();
  await expect(row).toBeVisible();
  await mobile(page).getByText('Запись').click();
  await page.getByLabel('Название идеи').fill('  ');
  await page.getByLabel('Выбрать файлы').setInputFiles({name:'звёзды.txt',mimeType:'text/plain',buffer:Buffer.from('Небо')});
  await button(page,'Сохранить мысль').click();
  await expect(page.locator('.note-row').filter({hasText:'звёзды.txt'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
});

test('Поиск остаётся локальным до явного запроса и отбрасывает запоздалый ответ',async({page})=>{
  let requests=0;
  let finish!:()=>void;
  const gate=new Promise<void>(resolve=>{finish=resolve;});
  await page.route('**/api/v1/vault/search**',async route=>{
    requests++;
    await gate;
    await route.fulfill({json:{results:[{path:'Устаревший ответ',excerpt:'Старая фраза',version:1}]}});
  });
  await page.goto('/');
  await page.locator('#thought').fill('Остаться на устройстве');
  await page.keyboard.press('Control+k');
  const search=page.getByLabel('Поиск по заметкам');
  await expect(search).toBeFocused();
  await search.fill('Старая фраза');
  await search.press('Enter');
  await button(page,'Идеи').click();
  expect(requests).toBe(0);
  await button(page,'Искать в Obsidian').click();
  await expect.poll(()=>requests).toBe(1);
  await search.fill('Новая фраза');
  const response=page.waitForResponse('**/api/v1/vault/search**');
  finish();
  await response;
  await expect(button(page,'Искать в Obsidian')).toBeEnabled();
  await expect(page.getByText('Устаревший ответ')).toHaveCount(0);
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await button(page,'Записать мысль').click();
  await expect(page.locator('#thought')).toHaveValue('Остаться на устройстве');
});

test('Фильтр ищет за пределами первых 50 строк, не отбрасывает одинаковые заголовки',async({page,context})=>{
  await page.goto('/');
  await expect(page.locator('#thought')).toBeVisible();
  await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
  await context.setOffline(true);
  await page.evaluate(async()=>{
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{
      const req=indexedDB.open('vault-terminal');
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
    const tx=db.transaction('notes','readwrite');
    for(let i=0;i<55;i++){
      tx.objectStore('notes').put({id:crypto.randomUUID(),source:'notebook:note',
        status:'LOCAL_PENDING',clientCreatedAt:new Date(Date.now()+i*1000).toISOString(),
        text:'# Конспект\n\n'+(i<2?'Редкий раздел':'Раздел '+i)});
    }
    await new Promise<void>((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});
    db.close();
  });
  // Сырые операции IndexedDB не рассылают события Dexie. Читаем базу заново.
  await page.reload();
  await button(page,'Заметки').click();
  const rows=page.locator('.note-row');
  await expect(rows).toHaveCount(50);
  await page.getByLabel('Поиск по заметкам').fill('редкий');
  await expect(rows).toHaveCount(2);
  await button(page,'Очистить поиск').click();
  await page.getByRole('button',{name:/Показать ещё/}).click();
  await expect(page.locator('.note-row').filter({hasText:'Конспект'})).toHaveCount(55);
});

test('Ошибка входа не меняет сервер фоновой синхронизации, повтор проверяет сессию',async({page})=>{
  let allow=false;
  await page.route('http://127.0.0.1:5188/**',async route=>{
    const allowed=allow && route.request().url().includes('sync?');
    await route.fulfill({status:200,json:allowed?{events:[],hasMore:false,nextCursor:'0'}:{}});
  });
  await page.goto('/');
  await button(page,'Настройки').click();
  const address=page.getByLabel('Адрес сервера');
  await address.fill('http://127.0.0.1:5188');
  const token=page.getByLabel('Токен подключения');
  await expect(token).toHaveAttribute('type','password');
  await token.fill('synthetic');
  await button(page,'Подключить устройство').click();
  await expect(page.getByRole('alert')).toContainText('Прежние настройки сохранены');
  await button(page,'Записать мысль').click();
  await button(page,'Настройки').click();
  await expect(address).toHaveValue('');
  allow=true;
  await address.fill('http://127.0.0.1:5188');
  await token.fill('synthetic');
  await button(page,'Подключить устройство').click();
  await expect(page.getByRole('status')).toContainText('Устройство подключено и проверено');
  await expect(token).toHaveValue('');
  await page.reload();
  await button(page,'Настройки').click();
  await expect(address).toHaveValue('http://127.0.0.1:5188');
});
