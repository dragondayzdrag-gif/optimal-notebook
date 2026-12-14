import { chromium, expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const rate = 16000;
const frequencies = [430, 730, 1030, 1330, 1630];
const recorderHeading = 'Голосовое сообщение';
const finishHeading = 'Завершить запись?';
const stopLabel = /^Остановить ·/;
const confirmLabel = 'Завершить и сохранить';

function markerWav() {
  const frames = 24 * rate;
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
    const frequency = frequencies[Math.min(frequencies.length - 1, Math.floor(frame / (4 * rate)))];
    wav.writeInt16LE(Math.round(18000 * Math.sin(frame * 2 * Math.PI * frequency / rate)), 44 + 2 * frame);
  }
  return wav;
}

function spectralAmplitude(wav: Buffer, second: number, frequency: number) {
  const frames = rate / 4;
  const offset = Math.round(second * rate);
  let real = 0, imaginary = 0;
  for (let frame = 0; frame < frames; frame++) {
    const wave = wav.readInt16LE(44 + 2 * (frame + offset));
    const angle = frame * 2 * Math.PI * frequency / rate;
    real += wave * Math.cos(angle);
    imaginary += wave * Math.sin(angle);
  }
  return Math.round(2 * Math.hypot(real, imaginary) / frames);
}

async function localRows<T>(page: Page, database: string, store: string) {
  return page.evaluate(({database, store}) => new Promise<T[]>((resolve, reject) => {
    const open = indexedDB.open(database);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const read = open.result.transaction(store).objectStore(store).getAll();
      read.onsuccess = () => { open.result.close(); resolve(read.result); };
      read.onerror = () => { open.result.close(); reject(read.error); };
    };
  }), {database, store});
}

async function localNotes(page: Page) {
  const [settings] = await localRows<{deviceId: string}>(page, 'vault-terminal', 'settings');
  const notes = await localRows<{id: string; deviceId: string}>(page, 'vault-terminal', 'notes');
  return notes.filter(note => note.deviceId === settings.deviceId);
}

async function savedCount(page: Page) {
  return (await localNotes(page)).length;
}

async function draftMs(page: Page) {
  const drafts = await localRows<{durationMs: number}>(page, 'vault-terminal-voice-drafts', 'drafts');
  return drafts[0]?.durationMs ?? 0;
}

async function openRecorder(page: Page, context: BrowserContext) {
  await page.goto('/');
  await expect(page.getByRole('heading', {name: 'Быстрая запись'})).toBeVisible();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  await context.setOffline(true);
  await page.getByRole('button', {name: 'Записать голосовое'}).click();
  const recorder = page.locator('dialog[data-voice-dialog][open]');
  await expect(recorder.getByRole('heading', {name: recorderHeading})).toBeVisible();
  return recorder;
}

async function center(locator: Locator) {
  const box = (await locator.boundingBox())!;
  return {x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2)};
}

async function backdropTap(page: Page, dialog: Locator, touch: boolean) {
  const box = (await dialog.boundingBox())!;
  const x = Math.round(box.x + box.width / 2);
  const y = Math.floor(box.y / 2);
  expect(y).toBeGreaterThan(0);
  expect(y).toBeLessThan(box.y);
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

async function androidBackBridge(page: Page) {
  return page.evaluate(() => {
    const dialog = document.querySelector('dialog[open]');
    if (!dialog) return false;
    dialog.dispatchEvent(new Event('cancel', {cancelable: true}));
    return true;
  });
}

async function downloadWav(page: Page, note: Locator) {
  const pending = page.waitForEvent('download');
  await note.getByRole('button', {name: /^Скачать .*\.wav$/}).click();
  const stream = await (await pending).createReadStream();
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(Buffer.from(part));
  return Buffer.concat(parts);
}

async function holdNotesWrites(page: Page) {
  // Keep the real save waiting on IndexedDB until the test releases this write transaction.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('vault-terminal');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('notes', 'readwrite');
      let held = true;
      (window as Window & {releaseTestNotes?: () => void}).releaseTestNotes = () => { held = false; };
      tx.oncomplete = () => open.result.close();
      tx.onerror = () => reject(tx.error);
      const store = tx.objectStore('notes');
      const hold = () => {
        const request = store.get('voice-test-never-created');
        request.onsuccess = () => { if (held) hold(); resolve(); };
      };
      hold();
    };
  }));
}

async function releaseNotesWrites(page: Page) {
  await page.evaluate(() => (window as Window & {releaseTestNotes?: () => void}).releaseTestNotes?.());
}

test('mobile taps and Back preserve recording bytes until one explicit save', async ({baseURL}, testInfo) => {
  const input = testInfo.outputPath('marker-microphone.wav');
  await writeFile(input, markerWav());
  const browser = await chromium.launch({channel: process.env.PLAYWRIGHT_CHANNEL ?? 'msedge',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--use-file-for-fake-audio-capture=' + input + '%noloop']});
  try {
    const context = await browser.newContext({baseURL, permissions: ['microphone'], isMobile: true, hasTouch: true,
      viewport: {width: 390, height: 844}});
    const page = await context.newPage();
    const modal = await openRecorder(page, context);
    const question = modal.getByRole('heading', {name: finishHeading, exact: true});
    const stop = modal.getByRole('button', {name: stopLabel});
    const confirm = modal.getByRole('button', {name: confirmLabel, exact: true});
    const cancel = modal.getByRole('button', {name: 'Вернуться к записи', exact: true});
    const close = modal.getByRole('button', {name: 'Закрыть', exact: true});
    await modal.getByRole('button', {name: 'Записать голос', exact: true}).tap();
    await expect(stop).toBeVisible();
    await expect.poll(() => draftMs(page)).toBeGreaterThanOrEqual(1024);
    const backdropAtMs = await draftMs(page);
    await backdropTap(page, modal, true);
    await expect(question).toHaveCount(0);
    await expect(stop).toBeEnabled();
    await page.screenshot({path: testInfo.outputPath('mobile-recording-after-backdrop.png')});
    // Повторные Escape после касания не должны скрывать работающий микрофон.
    for(let i=0;i<4;i++) {
      await page.keyboard.press('Escape');
      await expect(modal).toBeVisible();
      await expect(question).toHaveCount(i%2===0?1:0);
    }
    await expect(stop).toBeEnabled();
    await expect.poll(() => draftMs(page), {timeout: 12_000}).toBeGreaterThanOrEqual(5120);
    expect(await savedCount(page)).toBe(0);

    const formerStop = await center(stop);
    const questionOpenedAtMs = await draftMs(page);
    await page.touchscreen.tap(formerStop.x, formerStop.y);
    await expect(question).toBeVisible();
    await expect(modal.getByText('Микрофон продолжает записывать.')).toBeVisible();
    await expect(cancel).toBeFocused();
    await page.touchscreen.tap(formerStop.x, formerStop.y);
    await expect(question).toBeVisible();
    await expect(confirm).toBeEnabled();
    await page.touchscreen.tap(formerStop.x, formerStop.y);
    await expect(question).toBeVisible();
    expect(await savedCount(page)).toBe(0);
    await page.screenshot({path: testInfo.outputPath('mobile-confirmation.png')});
    await expect.poll(() => draftMs(page), {timeout: 12_000}).toBeGreaterThanOrEqual(9728);
    const questionClosedAtMs = await draftMs(page);
    expect(await savedCount(page)).toBe(0);
    await cancel.tap();
    await expect(question).toHaveCount(0);
    await expect(stop).toBeEnabled();

    await close.tap();
    await expect(question).toBeVisible();
    expect(await androidBackBridge(page)).toBe(true);
    await expect(question).toHaveCount(0);
    expect(await androidBackBridge(page)).toBe(true);
    await expect(question).toBeVisible();
    expect(await androidBackBridge(page)).toBe(true);
    await expect(question).toHaveCount(0);
    await expect.poll(() => draftMs(page), {timeout: 12_000}).toBeGreaterThanOrEqual(13824);

    await modal.getByRole('button', {name: 'Пауза', exact: true}).tap();
    const resume = modal.getByRole('button', {name: 'Продолжить', exact: true});
    await expect(resume).toBeVisible();
    await stop.tap();
    await expect(modal.getByText('Запись остаётся на паузе.')).toBeVisible();
    await expect(confirm).toBeEnabled();
    const pausedAt = await draftMs(page);
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(resume).toBeEnabled();
    expect(await draftMs(page)).toBe(pausedAt);
    await resume.tap();
    await expect.poll(() => draftMs(page)).toBeGreaterThan(pausedAt);
    expect(await savedCount(page)).toBe(0);

    await stop.tap();
    await expect(confirm).toBeEnabled();
    await holdNotesWrites(page);
    try {
      await confirm.tap();
      const saving = modal.getByRole('button', {name: 'Сохраняю…', exact: true});
      await expect(saving).toBeVisible();
      await backdropTap(page, modal, true);
      await close.tap();
      await page.keyboard.press('Escape');
      expect(await androidBackBridge(page)).toBe(true);
      await expect(saving).toBeVisible();
    } finally { await releaseNotesWrites(page); }

    const note = page.getByRole('dialog').filter({has: page.getByRole('heading', {name: 'Заметка', exact: true})});
    await expect(note).toBeVisible();
    await expect(note.getByRole('button', {name: /^Скачать .*\.wav$/})).toBeVisible();
    await expect.poll(() => savedCount(page)).toBe(1);
    await expect.poll(() => localRows(page, 'vault-terminal-voice-drafts', 'drafts')).toEqual([]);
    const wav = await downloadWav(page, note);
    const second = await downloadWav(page, note);
    expect(second).toEqual(wav);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt32LE(24)).toBe(rate);
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
    const durationMs = (wav.length - 44) / (rate * 2) * 1000;
    expect(durationMs).toBeGreaterThanOrEqual(13824);
    const amplitudes = [2, 5, 9, 13].map((second, index) => {
      const samples = frequencies.map(frequency => spectralAmplitude(wav, second, frequency));
      expect(samples[index]).toBeGreaterThan(2000);
      expect(samples[index]).toBeGreaterThan(5 * Math.max(...samples.filter((_, position) => position !== index)));
      return {second, frequency: frequencies[index], amplitude: samples[index]};
    });
    const [savedNote] = await localNotes(page);
    const attachments = await localRows<{sha256: string; size: number; targetId: string}>(page, 'vault-terminal', 'attachments');
    const sha256 = createHash('sha256').update(wav).digest('hex');
    expect(attachments.filter(file => file.targetId === savedNote.id)).toEqual([expect.objectContaining({sha256, size: wav.length})]);
    await writeFile(testInfo.outputPath('recorded-microphone.wav'), wav);
    await writeFile(testInfo.outputPath('wav-integrity.json'), JSON.stringify({
      size: wav.length, sha256, durationMs, backdropAtMs, questionOpenedAtMs, questionClosedAtMs, amplitudes,
    }, null, 2));
    await note.getByRole('button', {name: 'Прослушать', exact: true}).click();
    await expect.poll(() => note.locator('audio').evaluate(audio => (audio as HTMLAudioElement).duration)).toBeGreaterThan(13);
    await page.screenshot({path: testInfo.outputPath('mobile-saved-wav.png')});
    await note.getByRole('button', {name: 'Редактировать', exact: true}).click();
    await expect(page.getByRole('heading', {name: 'Редактировать заметку'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await savedCount(page)).toBe(1);
  } finally { await browser.close(); }
});

test('desktop mic permission pending, denial and dismissal keep their own confirmation state', async ({baseURL}, testInfo) => {
  const browser = await chromium.launch({channel: process.env.PLAYWRIGHT_CHANNEL ?? 'msedge',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']});
  try {
    const context = await browser.newContext({baseURL, permissions: ['microphone'], viewport: {width: 1366, height: 900}});
    await context.addInitScript(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = constraints => new Promise<MediaStream>((resolve, reject) => {
        (window as Window & {testMicDecision?: (allow: boolean) => void}).testMicDecision = allow => {
          if (allow) void original(constraints).then(stream => {
            (window as Window & {testMicTrack?: MediaStreamTrack}).testMicTrack = stream.getAudioTracks()[0];
            resolve(stream);
          }, reject);
          else reject(new DOMException('Denied by test permission fixture', 'NotAllowedError'));
        };
      });
    });
    const page = await context.newPage();
    const modal = await openRecorder(page, context);
    const opening = modal.getByRole('button', {name: 'Открываю микрофон…'});
    const start = modal.getByRole('button', {name: 'Записать голос', exact: true});
    const openingQuestion = modal.getByRole('heading', {name: 'Отменить открытие микрофона?', exact: true});
    const activeQuestion = modal.getByRole('heading', {name: finishHeading, exact: true});
    const close = modal.getByRole('button', {name: 'Закрыть', exact: true});
    const decide = async (allow: boolean) => {
      await page.waitForFunction(() => !!(window as Window & {testMicDecision?: unknown}).testMicDecision);
      await page.evaluate(allow => {
        const state = window as Window & {testMicDecision?: (allow: boolean) => void};
        const action = state.testMicDecision;
        delete state.testMicDecision;
        action?.(allow);
      }, allow);
    };

    await start.click();
    await expect(opening).toBeVisible();
    await backdropTap(page, modal, false);
    await expect(openingQuestion).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(openingQuestion).toBeVisible();
    await page.screenshot({path: testInfo.outputPath('desktop-pending-permission.png')});
    await modal.getByRole('button', {name: 'Дождаться микрофона'}).click();
    await expect(openingQuestion).toHaveCount(0);
    await decide(false);
    await expect(modal.getByRole('status')).toContainText('Разрешите доступ к микрофону');
    await expect(start).toBeEnabled();
    expect(await draftMs(page)).toBe(0);
    expect(await savedCount(page)).toBe(0);

    await start.click();
    await expect(opening).toBeVisible();
    await close.click();
    await expect(openingQuestion).toBeVisible();
    await modal.getByRole('button', {name: 'Отменить открытие', exact: true}).click();
    await expect(modal).toHaveCount(0);
    await decide(true);
    await expect.poll(() => page.evaluate(() => (window as Window & {testMicTrack?: MediaStreamTrack}).testMicTrack?.readyState))
      .toBe('ended');
    expect(await draftMs(page)).toBe(0);
    expect(await savedCount(page)).toBe(0);

    await page.getByRole('button', {name: 'Записать голосовое'}).click();
    await start.click();
    await expect(opening).toBeVisible();
    await close.click();
    await expect(openingQuestion).toBeVisible();
    await decide(true);
    await expect(modal.getByRole('button', {name: stopLabel})).toBeEnabled();
    await expect(openingQuestion).toHaveCount(0);
    await expect.poll(() => draftMs(page)).toBeGreaterThanOrEqual(512);
    await page.keyboard.press('Escape');
    await expect(activeQuestion).toBeVisible();
    await expect(modal.getByRole('button', {name: 'Вернуться к записи'})).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(activeQuestion).toHaveCount(0);
    expect(await savedCount(page)).toBe(0);
    await page.screenshot({path: testInfo.outputPath('desktop-escape-keeps-recording.png')});
    await page.reload();
    await page.getByRole('button', {name: 'Записать голосовое'}).click();
    await expect(modal.getByRole('button', {name: /^Сохранить черновик/})).toBeVisible();
    await close.click();
    await expect(modal).toHaveCount(0);
    expect(await savedCount(page)).toBe(0);
    await page.getByRole('button', {name: 'Написать заметку'}).click();
    await expect(page.getByRole('heading', {name: 'Новая заметка'})).toBeVisible();
    await page.getByLabel('Текст заметки').fill('Незавершённая запись');
    expect(await androidBackBridge(page)).toBe(true);
    await expect(page.getByRole('heading', {name:'Закрыть без сохранения?'})).toBeVisible();
    expect(await androidBackBridge(page)).toBe(true);
    await expect(page.getByLabel('Текст заметки')).toHaveValue('Незавершённая запись');
    await page.getByLabel('Текст заметки').clear();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally { await browser.close(); }
});
