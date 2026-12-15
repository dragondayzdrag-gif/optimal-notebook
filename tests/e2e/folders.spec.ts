import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Snapshots } from '../../apps/web/src/history';
import { wavHeader } from '../../apps/web/src/voiceStorage';

test.use({serviceWorkers:'block',timezoneId:'Europe/Moscow'});

const button=(scope:Page|Locator,name:string)=>scope.getByRole('button',{name,exact:true});
const dialog=(page:Page,name:string)=>page.getByRole('dialog',{name,exact:true});
const folder=(page:Page)=>page.getByLabel('Фильтр по папке');
const choose=(page:Page,label:string)=>folder(page).selectOption({label});
const row=(page:Page,text:string)=>page.locator('.note-row').filter({hasText:text});

// Ни чтение источников, ни запись не должны обращаться к общей базе других тестов.
async function setup(page:Page,history:Snapshots={}) {
  const unexpected:string[]=[];
  await page.context().route('**/api/**',route=>{
    const req=route.request(), path=new URL(req.url()).pathname;
    if(path.startsWith('/api/local-history/') && req.method()==='GET') {
      const data=history[path.split('/').at(-1) as keyof Snapshots];
      return data ? route.fulfill({json:data}) : route.fulfill({status:404});
    }
    if(req.method()==='GET' && path==='/api/v1/sync')
      return route.fulfill({json:{events:[],hasMore:false,nextCursor:'0'}});
    if(req.method()==='POST' && path==='/api/v1/sync/ack' && req.postData()==='{"cursor":"0"}')
      return route.fulfill({json:{ok:true}});
    if(req.method()==='GET' && path==='/api/v1/attachments')
      return route.fulfill({json:{attachments:[],hasMore:false,nextCursor:'0'}});
    unexpected.push(req.method()+' '+path);
    return route.fulfill({status:503});
  });
  await page.goto('/');
  await expect(page.getByLabel('Что сейчас в голове?')).toBeVisible();
  return ()=>expect(unexpected).toEqual([]);
}

function records(page:Page) {
  return page.evaluate(async()=>{
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{
      const open=indexedDB.open('vault-terminal');
      open.onsuccess=()=>resolve(open.result);
      open.onerror=()=>reject(open.error);
    });
    try {
      const stores=['notes','queue','reminders','attachments','fileBlobs','meta'];
      const tx=db.transaction(stores);
      const [notes,queue,reminders,attachments,files,meta]=await Promise.all(stores.map(name=>
        new Promise<unknown[]>((resolve,reject)=>{
          const read=tx.objectStore(name).getAll();
          read.onsuccess=()=>resolve(read.result);
          read.onerror=()=>reject(read.error);
        })));
      const audio=await Promise.all(files.map(async file=>
        Array.from(new Uint8Array(await (file as {blob:Blob}).blob.arrayBuffer()))));
      return {raw:{notes,queue,reminders,attachments,audio},metadata:JSON.stringify(meta)};
    } finally {db.close();}
  });
}

async function createFolder(page:Page,name:string) {
  await button(page,'Новая папка').click();
  const form=dialog(page,'Новая папка');
  await form.getByLabel('Название папки').fill(name);
  await button(form,'Создать').click();
  await expect(form).toHaveCount(0);
}

async function moveCard(page:Page,name:string) {
  await button(page,'Переместить в папку').click();
  await button(dialog(page,'Переместить в папку'),name).click();
  await expect(button(page,'Переместить в папку')).toContainText(name);
}

test('Без сети папка следует за правкой заметки, её удаление сохраняет идею, версии и очередь',async({page,context})=>{
  const checkRequests=await setup(page);
  await context.setOffline(true);
  await page.getByLabel('Что сейчас в голове?').fill('Идея маяка');
  await button(page,'Сохранить мысль').click();
  await expect(row(page,'Идея маяка')).toBeVisible();
  await button(page,'Написать заметку').click();
  await page.getByLabel('Название заметки').fill('Карта берега');
  await page.getByLabel('Текст заметки').fill('Северный мыс');
  await button(page,'Сохранить заметку').click();
  await button(page,'Переместить в папку').click();
  const move=dialog(page,'Переместить в папку');
  await button(move,'Новая папка').click();
  await move.getByLabel('Название папки').fill('Маршруты');
  await button(move,'Создать и переместить').click();
  await expect(button(page,'Переместить в папку')).toContainText('Маршруты');
  await button(page,'Редактировать').click();
  await page.getByLabel('Текст заметки').fill('Южный мыс');
  await button(page,'Сохранить заметку').click();
  await expect(button(page,'Переместить в папку')).toContainText('Маршруты');
  await expect(page.locator('.note-history .raw-text')).toHaveText('# Карта берега\n\nСеверный мыс');
  await button(page,'Закрыть').click();
  await button(page,'Входящие').click();
  const before=(await records(page)).raw;
  expect(before.notes).toHaveLength(3);
  expect(before.queue).toHaveLength(3);
  await row(page,'Идея маяка').click();
  await moveCard(page,'Маршруты');
  await button(page,'Закрыть').click();
  await choose(page,'Маршруты · 2');
  await expect(row(page,'Южный мыс')).toHaveCount(1);
  await expect(row(page,'Идея маяка')).toHaveCount(1);
  await button(page,'Переименовать папку').click();
  await page.getByLabel('Название папки').fill('Побережье');
  await button(page,'Сохранить').click();
  await expect(folder(page).locator('option:checked')).toHaveText('Побережье · 2');
  await button(page,'Удалить папку').click();
  const confirm=dialog(page,'Удалить папку?');
  await button(confirm,'Отмена').click();
  await expect(folder(page).locator('option:checked')).toHaveText('Побережье · 2');
  await button(page,'Удалить папку').click();
  await button(confirm,'Удалить папку').click();
  await choose(page,'Без папки · 2');
  await expect(page.locator('.note-row strong')).toHaveText(['Карта берега','Идея маяка']);
  await expect(folder(page).locator('option')).toHaveCount(2);
  expect((await records(page)).raw).toEqual(before);
  checkRequests();
});

test('Аудиозапись после сбоя распознавания сохраняет WAV при перемещении и снятии папки',async({page})=>{
  // Модуль импорта WAV подгружается отдельно. Отключаем отправку и прерываем только запуск распознавания.
  await page.addInitScript(()=>Object.defineProperty(navigator,'onLine',{value:false}));
  await page.route('**/voice/vosk-worker-*.js',route=>route.abort());
  const checkRequests=await setup(page);
  const buffer=Buffer.concat([Buffer.from(wavHeader(320)),Buffer.alloc(320)]);
  await button(page,'Записать голосовое').click();
  await page.getByLabel('Выбрать WAV для расшифровки').setInputFiles({name:'Тишина.wav',mimeType:'audio/wav',buffer});
  await expect(dialog(page,'Заметка').getByRole('alert')).toContainText('Запись сохранена');
  await button(page,'Закрыть').click();
  await button(page,'Заметки').click();
  const before=(await records(page)).raw;
  expect(before.audio).toEqual([[...buffer]]);
  await createFolder(page,'Звуки');
  await row(page,'Голосовая заметка').click();
  await moveCard(page,'Звуки');
  await button(page,'Закрыть').click();
  await page.reload();
  await button(page,'Заметки').click();
  await choose(page,'Звуки · 1');
  await row(page,'Голосовая заметка').click();
  await moveCard(page,'Без папки');
  await button(page,'Закрыть').click();
  await expect(page.locator('.note-row')).toHaveCount(0);
  await choose(page,'Без папки · 1');
  await expect(row(page,'Голосовая заметка')).toBeVisible();
  expect((await records(page)).raw).toEqual(before);
  checkRequests();
});

test('На телефоне выбор за первой страницей различает одноимённые записи и сохраняет связь версий',async({page},info)=>{
  await page.setViewportSize({width:320,height:640});
  const rawId='61370986-7d2c-4a14-9ee5-406b55ee39cb';
  const note=(id:string,title:string,text:string,day:number)=>({
    id,title,text,createdAt:Date.UTC(2026,0,1),updatedAt:Date.UTC(2026,0,day)
  });
  const checkRequests=await setup(page,{
    library:{notes:[note('same','Журнал','Проба воды',3)]},
    local:{notes:[{...note('survey.md','Обзор бухты','Восточная кромка',2),rawId,path:'Маршрут/survey.md'}]},
    notebook:{notes:[
      ...Array.from({length:50},(_,i)=>note('day-'+i,'День '+i,'Архив',i+4)),
      note('same','Журнал','Замер ветра',1),
      {...note(rawId,'Прошлый обзор','Глубина фарватера',1),rawId},
    ]},
  });
  await button(page,'Входящие').click();
  await expect(page.locator('.note-row')).toHaveCount(50);
  await createFolder(page,'Экспедиция');
  await expect(folder(page).locator('option:checked')).toHaveText('Все папки · 53');
  await button(page,'Новая папка').click();
  const form=dialog(page,'Новая папка');
  await form.getByLabel('Название папки').fill('  экспедиция  ');
  await button(form,'Создать').click();
  await expect(form.getByRole('alert')).toContainText('уже есть');
  await button(form,'Отмена').click();
  await button(page,'Выбрать').click();
  await expect(button(page,'Переместить')).toBeDisabled();
  await button(page,'Показать ещё 3').click();
  for(const text of ['Проба воды','Обзор бухты']) {
    await page.locator('.selectable-note').filter({hasText:text}).getByRole('checkbox').check();
  }
  await button(page,'Переместить').click();
  await button(dialog(page,'Переместить в папку'),'Экспедиция').click();
  await page.reload();
  await button(page,'Заметки').click();
  await choose(page,'Экспедиция · 2');
  await expect(page.locator('.note-row .snippet')).toHaveText(['Проба воды','Восточная кромка']);
  await expect(page.locator('.note-row .folder-tag')).toHaveText(['Экспедиция','Экспедиция']);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.screenshot({path:info.outputPath('mobile-folders.png')});
  await page.getByLabel('Источник записей').selectOption('notebook');
  await page.getByLabel('Поиск по заметкам').fill('фарватера');
  await row(page,'Прошлый обзор').click();
  await expect(button(page,'Переместить в папку')).toContainText('Экспедиция');
  await moveCard(page,'Без папки');
  await button(page,'Закрыть').click();
  await expect(page.locator('.note-row')).toHaveCount(0);
  await button(page,'Очистить поиск').click();
  await page.getByLabel('Источник записей').selectOption('all');
  await expect(page.locator('.note-row .snippet')).toHaveText(['Проба воды']);
  // Выбор всех относится к фильтру, включая две строки за первой страницей.
  await choose(page,'Без папки · 52');
  await expect(page.locator('.note-row')).toHaveCount(50);
  await createFolder(page,'Архивная');
  await button(page,'Выбрать').click();
  await button(page,'Выбрать все').click();
  await expect(page.getByText('Выбрано · 52')).toBeVisible();
  await button(page,'Переместить').click();
  await button(dialog(page,'Переместить в папку'),'Архивная').click();
  await choose(page,'Архивная · 52');
  await button(page,'Показать ещё 2').click();
  await expect(page.locator('.note-row')).toHaveCount(52);
  await expect(row(page,'Замер ветра')).toBeVisible();
  await expect(row(page,'Восточная кромка')).toBeVisible();
  await expect(row(page,'Проба воды')).toHaveCount(0);
  await choose(page,'Экспедиция · 1');
  await expect(page.locator('.note-row .snippet')).toHaveText(['Проба воды']);
  const {raw,metadata}=await records(page);
  expect(raw).toEqual({notes:[],queue:[],reminders:[],attachments:[],audio:[]});
  expect(metadata).not.toContain(rawId);
  expect(metadata).not.toMatch(/survey\.md|library:same|Проба воды|Восточная кромка|фарватера/);
  checkRequests();
});

test('Местный план на 29 февраля переживает перезагрузку, перенос и отмену удаления без напоминаний',async({page},info)=>{
  await page.clock.setFixedTime(new Date('2028-02-28T21:15:00Z'));
  const checkRequests=await setup(page);
  await button(page,'План на день').click();
  const date=page.getByLabel('Дата плана');
  const input=page.getByLabel('Новое дело');
  const task=(name:string)=>page.getByRole('checkbox',{name,exact:true});
  await expect(date).toHaveValue('2028-02-29');
  await input.fill('    ');
  await expect(button(page,'Добавить')).toBeDisabled();
  await input.fill('Прочитать раздел');
  await button(page,'Добавить').click();
  await expect(task('Прочитать раздел')).not.toBeChecked();
  await input.fill('Выбрать маршрут');
  await page.getByLabel('Время дела').fill('08:15');
  await button(page,'Добавить').click();
  await expect(page.locator('.day-task').first()).toContainText('08:15');
  // Отметка подтверждается после транзакции IndexedDB и обновления подписки Dexie.
  await task('Выбрать маршрут').click();
  await expect(task('Выбрать маршрут')).toBeChecked();
  await expect(page.getByText('Выполнено 1 из 2')).toBeVisible();
  await page.screenshot({path:info.outputPath('desktop-day.png')});
  await button(page,'Завтра').click();
  await expect(date).toHaveValue('2028-03-01');
  await expect(page.locator('.day-task')).toHaveCount(0);
  await input.fill('Собрать рюкзак');
  await button(page,'Добавить').click();
  await expect(task('Собрать рюкзак')).toBeVisible();

  await page.setViewportSize({width:320,height:640});
  await page.reload();
  await button(page,'План').click();
  await expect(date).toHaveValue('2028-02-29');
  await expect(task('Выбрать маршрут')).toBeChecked();
  await task('Выбрать маршрут').click();
  await expect(task('Выбрать маршрут')).not.toBeChecked();
  await expect(page.getByText('Выполнено 0 из 2')).toBeVisible();
  await button(page.locator('.day-task').filter({hasText:'Выбрать маршрут'}),'Изменить дело').click();
  const edit=dialog(page,'Изменить дело');
  await edit.getByLabel('Название дела').fill('Купить билет');
  await edit.getByLabel('Дата дела').fill('2028-03-01');
  await edit.getByLabel('Время').fill('09:30');
  await button(edit,'Сохранить').click();
  await expect(date).toHaveValue('2028-03-01');
  await expect(page.locator('.day-task')).toContainText(['09:30','Собрать рюкзак']);
  await expect(task('Купить билет')).not.toBeChecked();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.screenshot({path:info.outputPath('mobile-day.png')});
  await button(page,'Предыдущий день').click();
  await expect(page.locator('.day-task')).toHaveText(['Прочитать раздел']);
  await button(page,'Следующий день').click();
  const remove=button(page.locator('.day-task').filter({hasText:'Купить билет'}),'Удалить дело');
  await remove.click();
  await button(dialog(page,'Удалить дело?'),'Отмена').click();
  await remove.click();
  await button(dialog(page,'Удалить дело?'),'Удалить').click();
  await expect(page.locator('.day-task')).toHaveText(['Собрать рюкзак']);
  await page.reload();
  await button(page,'План').click();
  await date.fill('2028-03-01');
  await expect(page.locator('.day-task')).toHaveText(['Собрать рюкзак']);
  const {raw}=await records(page);
  expect(raw).toEqual({notes:[],queue:[],reminders:[],attachments:[],audio:[]});
  checkRequests();
});
