import { chromium, expect, test, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { APP_VERSION, PROTOCOL_VERSION } from '../../packages/shared/src/index';

async function openNotebook(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', {name: 'Освободите голову.'})).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

async function openMobilePage(page: Page, name: string) {
  await page.getByRole('button', {name: 'Открыть меню'}).click();
  await page.getByRole('navigation', {name: 'Основная навигация'}).getByRole('button', {name, exact: true}).click();
}

async function downloadedBytes(page: Page, name: string) {
  const pending = page.waitForEvent('download');
  await page.getByRole('button', {name: 'Скачать ' + name, exact: true}).click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe(name);
  const stream = await download.createReadStream();
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(Buffer.from(part));
  return Buffer.concat(parts);
}

const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

test('desktop saves an offline idea and note separately, retains both RAW versions, and keeps the attachment', async ({page, context}, testInfo) => {
  await page.setViewportSize({width: 1366, height: 900});
  await openNotebook(page);
  await context.setOffline(true);
  const id = randomUUID();
  const title = 'План встречи ' + id;
  const initial = 'Первый текст\n  Исходник 🐝  ';
  const updated = 'Дополнено после встречи\nВторая строка';
  const idea = 'Отдельная идея ' + id;
  const filename = 'Материалы встречи.txt';
  const bytes = Buffer.from('Ссылка на материалы\r\n🎙\n', 'utf8');
  const ideaFile = Buffer.from('Список идей\n', 'utf8');
  await page.getByLabel('Что сейчас в голове?').fill(idea);
  await page.getByLabel('Выбрать файлы').setInputFiles({name: 'Вложение идеи.txt', mimeType: 'text/plain', buffer: ideaFile});
  await page.getByRole('button', {name: 'Сохранить мысль', exact: true}).click();
  await expect(page.getByRole('status')).toContainText('Сохранено локально');
  await page.getByRole('button', {name: 'Написать заметку'}).click();
  let modal = page.getByRole('dialog');
  await modal.getByLabel('Название заметки').fill(title);
  await modal.getByLabel('Текст заметки').fill(initial);
  await modal.getByLabel('Выбрать файлы').setInputFiles({name: filename, mimeType: 'text/plain', buffer: bytes});
  await modal.getByRole('button', {name: 'Сохранить заметку'}).click();
  await expect(modal.getByText(initial, {exact: false})).toBeVisible();
  expect(await downloadedBytes(page, filename)).toEqual(bytes);

  await modal.getByRole('button', {name: 'Редактировать', exact: true}).click();
  modal = page.getByRole('dialog');
  await expect(modal.getByLabel('Текст заметки')).toHaveValue(initial);
  await modal.getByLabel('Текст заметки').fill(updated);
  await modal.getByRole('button', {name: 'Сохранить заметку'}).click();
  await expect(modal.locator(':scope > .raw-text')).toHaveText('# ' + title + '\n\n' + updated);
  await expect(modal.getByText(filename, {exact: false})).toBeVisible();
  await modal.getByRole('button', {name: 'Закрыть', exact: true}).click();
  await page.reload();
  await page.getByRole('navigation', {name: 'Основная навигация'}).getByRole('button', {name: 'Заметки', exact: true}).click();
  await expect(page.getByRole('heading', {name: 'Заметки.'})).toBeVisible();
  await expect(page.locator('.note-row').filter({hasText: title})).toHaveCount(1);
  await expect(page.locator('.note-row').filter({hasText: idea})).toHaveCount(0);
  await page.locator('.note-row').filter({hasText: title}).click();
  await expect(modal.locator(':scope > .raw-text')).toHaveText('# ' + title + '\n\n' + updated);
  await modal.getByText('История версий', {exact: true}).click();
  await modal.locator('.note-history > details > summary').click();
  expect(await modal.locator('.note-history .raw-text').textContent()).toBe('# ' + title + '\n\n' + initial);
  await page.screenshot({path: testInfo.outputPath('desktop-notebook-offline.png')});
  expect(await downloadedBytes(page, filename)).toEqual(bytes);
  await context.setOffline(false);
  await expect(modal.getByText('Синхронизирован', {exact: false})).toBeVisible();
  const headers = {'X-Protocol-Version': PROTOCOL_VERSION, 'X-App-Version': APP_VERSION, 'X-Device-Id': randomUUID()};
  async function serverNotes() {
    const reply = await page.request.get('/api/v1/notes', {headers});
    expect(reply.status()).toBe(200);
    const {notes}: {notes: {id: string; text: string; source: string}[]} = await reply.json();
    return notes;
  }
  await expect.poll(async () => (await serverNotes()).filter(entry => entry.text.includes(id)).length).toBe(3);
  const notes = await serverNotes();
  const legacyRaw = notes.find(entry => entry.text === '# ' + title + '\n\n' + initial);
  expect(legacyRaw?.source).toBe('notebook:note');
  expect(notes.find(entry => entry.text === '# ' + title + '\n\n' + updated)?.source).toBe('notebook:note:' + legacyRaw?.id + ':' + legacyRaw?.id);
  const savedIdea = notes.find(entry => entry.text === idea);
  expect(savedIdea?.source).toBe('notebook:idea');
  const files = await (await page.request.get('/api/v1/attachments', {headers})).json();
  expect(files.attachments).toContainEqual(expect.objectContaining({targetId: legacyRaw?.id, targetType: 'note', sha256: digest(bytes)}));
  expect(files.attachments).toContainEqual(expect.objectContaining({targetId: savedIdea?.id, targetType: 'idea', sha256: digest(ideaFile)}));
});

test('narrow mobile view keeps reminder file actions reachable with a long filename', async ({page, context}, testInfo) => {
  await page.setViewportSize({width: 360, height: 720});
  await openNotebook(page);
  await openMobilePage(page, 'Настройки');
  await page.getByRole('button', {name: 'Светлая', exact: true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'classic-light');
  await context.setOffline(true);
  await openMobilePage(page, 'Напоминания');
  await page.getByRole('button', {name: 'Напоминание', exact: true}).click();
  const modal = page.getByRole('dialog');
  const title = 'Материалы по проекту ' + randomUUID();
  const filename = 'Приложение-с-длинным-названием-для-проверки-узкой-формы.pdf';
  const bytes = Buffer.from([0x00, 0x80, 0xff]);
  await modal.getByLabel('О чём напомнить').fill(title);
  await modal.getByLabel('Выбрать файлы').setInputFiles({name: filename, mimeType: 'application/pdf', buffer: bytes});
  await expect(modal.getByRole('button', {name: 'Убрать ' + filename})).toBeVisible();
  await modal.getByRole('button', {name: 'Сохранить напоминание'}).click();
  await expect(page.locator('.reminder-card').filter({hasText: title})).toBeVisible();
  await page.reload();
  await openMobilePage(page, 'Напоминания');
  await page.locator('.reminder-card').filter({hasText: title}).getByRole('button', {name: 'Изменить'}).click();
  await expect(modal.getByText(filename, {exact: false})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const modalFits = await modal.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth + 1);
  expect(modalFits).toBe(true);
  await page.screenshot({path: testInfo.outputPath('mobile-reminder-file.png')});
  expect(await downloadedBytes(page, filename)).toEqual(bytes);
});

function longPauseWav() {
  const rate = 16000, frames = rate * 19;
  const wav = Buffer.alloc(44 + 2 * frames);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (let frame = 0; frame < frames; frame++) {
    if (frame < rate * 2 || frame >= rate * 15) {
      wav.writeInt16LE(Math.round(18000 * Math.sin(frame * 2 * Math.PI * 440 / rate)), 44 + 2 * frame);
    }
  }
  return wav;
}

test('starts a microphone offline, records through a long pause, and recovers after the tab is closed', async ({baseURL}, testInfo) => {
  const path = testInfo.outputPath('microphone-pause.wav');
  await writeFile(path, longPauseWav());
  const browser = await chromium.launch({channel: process.env.PLAYWRIGHT_CHANNEL ?? 'msedge',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-audio-capture=' + path + '%noloop']});
  try {
    const context = await browser.newContext({baseURL, permissions: ['microphone'], viewport: {width: 390, height: 844}});
    let page = await context.newPage();
    await openNotebook(page);
    await context.setOffline(true);
    await page.reload();
    await page.getByRole('button', {name: 'Записать голосовое'}).click();
    await page.getByRole('button', {name: 'Записать голос', exact: true}).click();
    await expect(page.getByRole('button', {name: /Остановить · 00:(17|18|19)/})).toBeVisible({timeout: 30_000});
    await page.screenshot({path: testInfo.outputPath('mobile-recording-offline.png')});
    await page.getByRole('button', {name: 'Пауза', exact: true}).click();
    await expect(page.getByRole('status')).toContainText('Запись на паузе.');
    await page.getByRole('button', {name: 'Продолжить', exact: true}).click();
    await expect(page.getByRole('status')).toContainText('Идёт запись.');
    await page.close();
    page = await context.newPage();
    await page.goto('/');
    await page.getByRole('button', {name: 'Записать голосовое'}).click();
    await page.getByRole('button', {name: /Сохранить черновик/}).click();
    const modal = page.getByRole('dialog');
    const download = modal.getByRole('button', {name: /^Скачать .*\.wav$/});
    await expect(download).toBeVisible();
    const name = (await download.getAttribute('aria-label'))!.replace(/^Скачать /, '');
    const wav = await downloadedBytes(page, name);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.length).toBeGreaterThanOrEqual(17 * 32000 + 44);
    const peak = (from: number, to: number) => {
      let high = 0;
      for (let frame = 16000 * from; frame < 16000 * to; frame++) {
        high = Math.max(high, Math.abs(wav.readInt16LE(44 + 2 * frame)));
      }
      return high;
    };
    expect(peak(5, 12)).toBeLessThan(100);
    expect(peak(15.8, 16.4)).toBeGreaterThan(500);
    await modal.getByRole('button', {name: 'Прослушать'}).click();
    await expect.poll(() => modal.locator('audio').evaluate(audio => (audio as HTMLAudioElement).duration)).toBeGreaterThanOrEqual(17);
    await expect(modal.getByRole('button', {name: 'Расшифровать'})).toBeEnabled({timeout: 15_000});
    await page.screenshot({path: testInfo.outputPath('mobile-voice-recovered.png')});
  } finally { await browser.close(); }
});

test('real Russian WAV survives a failed offline recognition and can be recognized again using only the local model', async ({page, context}) => {
  const path = process.env.VT_QA_RUSSIAN_WAV;
  test.skip(!path, 'Set VT_QA_RUSSIAN_WAV to the independent Russian PCM fixture');
  test.setTimeout(180_000);
  const wav = await readFile(path!);
  const name = 'Русская запись.wav';
  const transcript = /определить.*столкновен.*земля/i;
  await openNotebook(page);
  await context.setOffline(true);
  await page.getByRole('button', {name: 'Записать голосовое'}).click();
  const modal = page.getByRole('dialog');
  await modal.getByLabel('Выбрать WAV для расшифровки').setInputFiles({name, mimeType: 'audio/wav', buffer: wav});
  await expect(modal.getByRole('heading', {name: 'Заметка'})).toBeVisible();
  await expect(modal.getByRole('alert')).toContainText('Запись сохранена');
  expect(await downloadedBytes(page, name)).toEqual(wav);
  await context.setOffline(false);
  await modal.getByRole('button', {name: 'Расшифровать'}).click();
  await expect(modal.locator(':scope > .raw-text')).toContainText(transcript, {timeout: 85_000});
  await expect(modal.getByRole('alert')).toHaveCount(0);
  expect(await downloadedBytes(page, name)).toEqual(wav);
  await modal.getByRole('button', {name: 'Закрыть', exact: true}).click();
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('button', {name: 'Записать голосовое'}).click();
  await modal.getByLabel('Выбрать WAV для расшифровки').setInputFiles({name, mimeType: 'audio/wav', buffer: wav});
  await expect(modal.locator(':scope > .raw-text')).toContainText(transcript, {timeout: 60_000});
  expect(await downloadedBytes(page, name)).toEqual(wav);
});
