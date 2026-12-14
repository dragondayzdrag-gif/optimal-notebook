import { expect, test, type Page } from '@playwright/test';

const file = {name: 'Материалы.txt', mimeType: 'text/plain', buffer: Buffer.from('Пример')};

async function openEditor(page: Page) {
  await page.goto('/');
  const open = page.getByRole('button', {name: 'Написать заметку'});
  await expect(open).toBeVisible();
  await page.context().setOffline(true);
  await open.click();
  const editor = page.getByRole('dialog', {name: 'Новая заметка'});
  await expect(editor.getByLabel('Название заметки')).toBeFocused();
  return editor;
}

test('Крестик и Escape защищают заголовок и текст, возврат к исходным значениям снимает предупреждение', async ({page}) => {
  const editor = await openEditor(page);
  const title = editor.getByLabel('Название заметки');
  const body = editor.getByLabel('Текст заметки');
  const question = page.getByRole('dialog', {name: 'Закрыть без сохранения?'});
  const resume = question.getByRole('button', {name: 'Продолжить редактирование'});

  await title.fill('План');
  await editor.getByRole('button', {name: 'Закрыть', exact: true}).click();
  await expect(resume).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(title).toHaveValue('План');
  await expect(title).toBeFocused();
  await title.clear();

  const text = 'Строка 1\n  Строка 2  ';
  await body.fill(text);
  await body.press('ArrowLeft');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(body).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(resume).toBeFocused();
  await resume.click();
  await expect(body).toHaveValue(text);
  await expect(body).toBeFocused();
  await expect(body).toHaveJSProperty('selectionStart', text.length - 1);
  await body.clear();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', {name: 'Написать заметку'})).toBeFocused();
});

test('Касание фона защищает новое вложение без текста, удаление вложения возвращает чистую форму', async ({page}) => {
  await page.setViewportSize({width: 360, height: 720});
  const editor = await openEditor(page);
  await editor.getByLabel('Выбрать файлы').setInputFiles(file);
  await editor.click({position: {x: 8, y: 30}});
  await expect(editor).toBeVisible();
  await page.mouse.click(4, 4);
  const question = page.getByRole('dialog', {name: 'Закрыть без сохранения?'});
  await expect(question).toContainText('Новые вложения не сохранятся');
  await question.getByRole('button', {name: 'Продолжить редактирование'}).click();
  await editor.getByRole('button', {name: 'Убрать ' + file.name}).click();
  await editor.getByRole('button', {name: 'Закрыть', exact: true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Отказ от правок сохраняет исходную заметку и не добавляет вложение или версию', async ({page}) => {
  const editor = await openEditor(page);
  await editor.getByLabel('Название заметки').fill('План поездки');
  await editor.getByLabel('Текст заметки').fill('Проверить маршрут');
  await editor.getByLabel('Текст заметки').press('Control+Enter');
  const details = page.getByRole('dialog', {name: 'Заметка', exact: true});
  const edit = details.getByRole('button', {name: 'Редактировать', exact: true});
  await edit.click();
  const revision = page.getByRole('dialog', {name: 'Редактировать заметку'});
  await revision.getByLabel('Текст заметки').clear();
  await revision.getByLabel('Выбрать файлы').setInputFiles(file);
  await page.keyboard.press('Escape');
  await page.getByRole('button', {name: 'Закрыть без сохранения', exact: true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', {name: /План поездки/}).click();
  await expect(details.locator('.raw-text')).toHaveText('# План поездки\n\nПроверить маршрут');
  await expect(details.getByText('История версий')).toHaveCount(0);
  await expect(details.getByText(file.name, {exact: false})).toHaveCount(0);
  await edit.click();
  await expect(revision).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

async function failNextRead(page: Page) {
  // Задерживаем одно чтение файла до события read-error.
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function () {
      Blob.prototype.arrayBuffer = read;
      return new Promise<ArrayBuffer>((_, reject) => {
        window.addEventListener('read-error', () => reject(new Error('Ошибка чтения файла')), {once: true});
      });
    };
  });
}

test('До конца записи закрытие заблокировано, после сбоя можно повторить сохранение', async ({page}) => {
  await page.setViewportSize({width: 360, height: 720});
  const editor = await openEditor(page);
  await editor.getByLabel('Название заметки').fill('План');
  await editor.getByLabel('Текст заметки').fill('Сохранить с файлом');
  await editor.getByLabel('Выбрать файлы').setInputFiles(file);
  const save = editor.getByRole('button', {name: 'Сохранить заметку'});
  const alert = editor.getByRole('alert');
  const expectVisibleError = async () => {
    await expect(alert).toHaveText('Ошибка чтения файла');
    await expect.poll(() => alert.evaluate(element => {
      const box = element.getBoundingClientRect();
      const dialog = element.closest('dialog')!.getBoundingClientRect();
      const visible = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return box.top >= dialog.top && box.bottom <= dialog.bottom && visible === element;
    })).toBe(true);
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    await failNextRead(page);
    await save.click();
    await expect(editor.getByRole('button', {name: 'Закрыть'})).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.mouse.click(4, 4);
    await expect(editor.getByLabel('Текст заметки')).toBeDisabled();
    await editor.evaluate(dialog => { dialog.scrollTop = 0; });
    await page.evaluate(() => window.dispatchEvent(new Event('read-error')));
    await expectVisibleError();
  }
  await page.keyboard.press('Escape');
  await page.getByRole('button', {name: 'Продолжить редактирование'}).click();
  await expectVisibleError();
  await expect(editor.getByLabel('Текст заметки')).toHaveValue('Сохранить с файлом');
  await save.click();
  const details = page.getByRole('dialog', {name: 'Заметка', exact: true});
  await expect(details.locator('.raw-text')).toHaveText('# План\n\nСохранить с файлом');
  await expect(details.getByRole('button', {name: 'Скачать ' + file.name})).toBeVisible();
});
