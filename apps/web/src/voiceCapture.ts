import { MAX_ATTACHMENT_BYTES } from '../../../packages/shared/src/index';
import { newVoiceDraft, persistPart, SAMPLE_RATE } from './voiceStorage';

export interface VoiceCapture { id: string; stop: () => void; pause: (paused: boolean) => void }
export async function startVoiceCapture(
  onTime: (durationMs: number) => void,
  onFinish: (id: string, notice: string) => void,
  initialDraft = newVoiceDraft(),
  onWakeLock: (held: boolean) => void = () => {},
  openingSignal?: AbortSignal,
): Promise<VoiceCapture> {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
    throw new Error('Для записи нужен доступ к микрофону через HTTPS или приложение Android');
  }
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  let stream: MediaStream | undefined;
  const checkOpening = () => {
    if (openingSignal?.aborted) throw new DOMException('Открытие микрофона отменено', 'AbortError');
  };
  const cancelOpening = () => {
    stream?.getTracks().forEach(track => track.stop());
    void context.close().catch(() => {});
  };
  openingSignal?.addEventListener('abort', cancelOpening, { once: true });
  try {
    checkOpening();
    await context.resume();
    checkOpening();
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true }, video: false });
    checkOpening(); // Permission may arrive after an explicit cancellation.
    await context.audioWorklet.addModule('/voice/pcm-capture.js');
    checkOpening();
    if (context.sampleRate !== SAMPLE_RATE) throw new Error('Устройство не поддерживает запись с частотой 16 кГц');
    const tracks = stream.getTracks();
    const source = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context, 'vault-pcm-capture', { channelCount: 1, channelCountMode: 'explicit' });
    let draft = initialDraft;
    let index = 0;
    let pending = Promise.resolve();
    let stopping = false;
    let finalized = false;
    let failed = false;
    let notice = '';
    let screenLock: WakeLockSentinel | undefined;
    let timer: ReturnType<typeof setTimeout>;
    function releaseScreen() {
      if (screenLock && !screenLock.released) void screenLock.release().catch(() => {});
      screenLock = undefined;
    }
    function background() {
      if (!stopping) {
        notice = 'Запись остановлена при сворачивании приложения';
        stop();
      }
    }
    function visibility() { if (document.visibilityState === 'hidden') background(); }
    function finish() {
      if (finalized) return;
      finalized = true;
      clearTimeout(timer);
      releaseScreen();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', background);
      tracks.forEach(track => track.stop());
      node.disconnect();
      source.disconnect();
      node.port.close();
      void context.close().catch(() => {});
      void pending.then(() => onFinish(draft.id, draft.size ? notice : notice || 'Звук не записан'));
    }
    function stop() {
      if (stopping || finalized) return;
      stopping = true;
      releaseScreen();
      tracks.forEach(track => track.stop());
      node.port.postMessage('stop');
      timer = setTimeout(finish, 1500); // A suspended mobile audio thread may no longer acknowledge the flush.
    }
    node.port.onmessage = ({ data }: MessageEvent<ArrayBuffer | null>) => {
      if (data === null) { finish(); return; }
      if (finalized) return;
      const pcm = new Blob([data]);
      pending = pending.then(async () => {
        if (failed) return;
        if (draft.size + pcm.size + 44 > MAX_ATTACHMENT_BYTES) {
          notice = 'Запись достигла лимита 128 МиБ'; stop(); return;
        }
        try {
          draft = await persistPart(draft, index++, pcm);
          onTime(draft.durationMs);
          if (draft.size + 32768 > MAX_ATTACHMENT_BYTES) {
            notice = 'Запись остановлена у лимита 128 МиБ'; stop();
          }
        } catch {
          failed = true;
          notice = 'Хранилище недоступно. Запись остановлена на последнем сохранённом фрагменте.';
          stop();
        }
      });
    };
    const interrupted = () => { if (!stopping) { notice = 'Микрофон был отключён'; stop(); } };
    tracks.forEach(track => track.addEventListener('ended', interrupted, { once: true }));
    node.onprocessorerror = interrupted;
    source.connect(node);
    node.connect(context.destination); // The worklet deliberately emits silence.
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', background);
    visibility();
    if (!stopping && navigator.wakeLock) {
      void navigator.wakeLock.request('screen').then(lock => {
        if (stopping || finalized) { void lock.release().catch(() => {}); return; }
        screenLock = lock;
        onWakeLock(true);
        lock.addEventListener('release', () => { if (!stopping && !finalized) onWakeLock(false); }, { once: true });
      }).catch(() => { if (!stopping && !finalized) onWakeLock(false); });
    } else { onWakeLock(false); }
    return { id: draft.id, stop, pause(paused) {
      if (stopping || finalized) return;
      tracks.forEach(track => { track.enabled = !paused; });
      node.port.postMessage(paused ? 'pause' : 'resume');
    } };
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop());
    await context.close().catch(() => {});
    if (error instanceof DOMException && error.name === 'NotAllowedError') throw new Error('Разрешите доступ к микрофону в настройках устройства или браузера');
    throw error;
  } finally {
    openingSignal?.removeEventListener('abort', cancelOpening);
  }
}
