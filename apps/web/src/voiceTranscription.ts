import type { ClientMessage, ServerMessage } from 'vosk-browser/dist/interfaces';
import { validateVoiceSize } from './voiceStorage';

const RATE = 16000;
const MODEL = '/voice/vosk-model-small-ru-0.22.tgz';
const WORKER = '/voice/vosk-worker-0.0.8.js';
const sign = (view: DataView, index: number) => String.fromCharCode(...new Uint8Array(view.buffer, index, 4));
interface Wave { channels: number; rate: number; offset: number; bytes: number }

export async function inspectVoiceWave(blob: Blob): Promise<Wave> {
  validateVoiceSize(blob.size);
  const header = new DataView(await blob.slice(0, 12).arrayBuffer());
  const unsupported = () => new Error('Для распознавания выберите WAV PCM 16 бит с одним или двумя каналами');
  if (header.byteLength < 12 || sign(header, 0) !== 'RIFF' || sign(header, 8) !== 'WAVE') throw unsupported();
  let channels = 0, rate = 0;
  for (let cursor = 12, count = 0; cursor + 8 <= blob.size && count < 256; count++) {
    const chunk = new DataView(await blob.slice(cursor, cursor + 24).arrayBuffer());
    const tag = sign(chunk, 0);
    const bytes = chunk.getUint32(4, true);
    const offset = cursor + 8;
    if (offset + bytes > blob.size) throw new Error('Аудиофайл повреждён или загружен не полностью');
    if (tag === 'fmt ') {
      if (bytes < 16 || chunk.getUint16(8, true) !== 1 || chunk.getUint16(22, true) !== 16) throw unsupported();
      channels = chunk.getUint16(10, true); rate = chunk.getUint32(12, true);
      if (![1, 2].includes(channels) || rate < 8000 || rate > 192000 || chunk.getUint16(20, true) !== 2 * channels) throw unsupported();
    }
    if (tag === 'data' && channels && bytes > 0) {
      if (bytes % (2 * channels)) throw unsupported();
      return { channels, rate, offset, bytes };
    }
    cursor = offset + bytes + (bytes % 2);
  }
  throw unsupported();
}

function request(worker: Worker, command: ClientMessage, transfer: Transferable[] = []) {
  return new Promise<ServerMessage | undefined>((resolve, reject) => {
    const timer = setTimeout(() => fail(), command.action === 'load' ? 180_000 : 60_000);
    function clean() {
      clearTimeout(timer);
      worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null;
    }
    function fail() {
      clean();
      reject(new Error(command.action === 'load'
        ? 'Не удалось открыть локальную модель. Для первого распознавания в браузере откройте приложение с интернетом и проверьте свободное место.'
        : 'Распознавание прервалось. Запись сохранена, можно повторить.'));
    }
    worker.onmessage = ({ data }: MessageEvent<ServerMessage | undefined>) => {
      if (data?.event === 'error') { fail(); return; }
      clean(); resolve(data);
    };
    worker.onerror = fail; worker.onmessageerror = fail;
    try { worker.postMessage(command, transfer); } catch { fail(); }
  });
}

async function recognize(blob: Blob, progress: (text: string) => void) {
  const wave = await inspectVoiceWave(blob);
  progress('Открываю русскую модель на устройстве…');
  const worker = new Worker(WORKER);
  try {
    worker.postMessage({ action: 'set', key: 'logLevel', value: -2 });
    const loaded = await request(worker, { action: 'load', modelUrl: MODEL });
    if (loaded?.event !== 'load' || !loaded.result) throw new Error('Не удалось загрузить модель распознавания');
    const recognizerId = crypto.randomUUID();
    await request(worker, { action: 'create', recognizerId, sampleRate: RATE });
    const words: string[] = [];
    const bytesPerSecond = wave.rate * wave.channels * 2;
    let percent = -1;
    for (let pos = 0; pos < wave.bytes; pos += bytesPerSecond) {
      const length = Math.min(bytesPerSecond, wave.bytes - pos);
      const raw = new Int16Array(await blob.slice(wave.offset + pos, wave.offset + pos + length).arrayBuffer());
      const frames = raw.length / wave.channels;
      const samples = new Float32Array(Math.max(1, Math.round(frames * RATE / wave.rate)));
      // The pinned worker expects float samples in signed 16-bit PCM units.
      for (let i = 0; i < samples.length; i++) {
        const index = Math.min(frames - 1, Math.floor(i * wave.rate / RATE)) * wave.channels;
        samples[i] = wave.channels === 1 ? raw[index] : (raw[index] + raw[index + 1]) / 2;
      }
      const result = await request(worker, { action: 'audioChunk', recognizerId, data: samples, sampleRate: RATE }, [samples.buffer]);
      if (result?.event === 'result' && result.result.text) words.push(result.result.text);
      const next = Math.floor((pos + length) / wave.bytes * 100);
      if (next !== percent) { percent = next; progress('Распознаю запись · ' + percent + '%'); }
    }
    const tail = await request(worker, { action: 'retrieveFinalResult', recognizerId });
    if (tail?.event === 'result' && tail.result.text) words.push(tail.result.text);
    const text = words.join(' ').trim();
    if (!text) throw new Error('Не удалось различить речь в записи. Аудио сохранено.');
    return text;
  } finally { worker.terminate(); }
}

let run: Promise<unknown> = Promise.resolve();
export function transcribeVoice(blob: Blob, onProgress: (text: string) => void = () => {}) {
  // Model initialization is memory intensive. Keep one worker per origin, even
  // when two tabs ask to recognize different notes at the same time.
  const invoke = () => recognize(blob, onProgress);
  const job = run.then(async () => navigator.locks ? await navigator.locks.request('vault-voice-model', invoke) : invoke());
  run = job.catch(() => {});
  return job;
}
