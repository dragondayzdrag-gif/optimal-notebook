import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { FileAudio, Mic, Pause, Play, Square } from 'lucide-react';
import { startVoiceCapture, type VoiceCapture } from './voiceCapture';
import { clearVoiceDraft, importVoice, newVoiceDraft, readVoiceDraft, voiceDb, type VoiceRecording } from './voiceStorage';
import { Modal, type DismissReason } from './Modal';
export type { VoiceRecording } from './voiceStorage';

interface Props {
  onSave: (recording: VoiceRecording) => Promise<unknown>;
  onClose: () => void;
}
type Mode = 'idle' | 'opening' | 'recording' | 'paused' | 'stopping' | 'saving';
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19).replace(/^00:/, '');
const explain = (error: unknown) => error instanceof Error ? error.message : 'Не удалось сохранить голосовую запись';
function withDraft(id: string, work: () => Promise<void>) {
  return navigator.locks ? navigator.locks.request('vault-voice-draft:' + id, { ifAvailable: true }, lock => {
    if (!lock) throw new Error('Запись открыта в другой вкладке');
    return work();
  }) : work();
}

export function VoiceRecorder({ onSave, onClose }: Props) {
  const [mode, renderMode] = useState<Mode>('idle');
  const modeRef = useRef<Mode>('idle');
  const [confirming, setConfirming] = useState(false);
  const [armed, setArmed] = useState(false);
  const safeAction = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const opening = useRef<AbortController | null>(null);
  const saveRequested = useRef(false);
  const [id, setId] = useState('');
  const [duration, setDuration] = useState(0);
  const [wakeHeld, setWakeHeld] = useState(false);
  const [message, setMessage] = useState('');
  const capture = useRef<VoiceCapture | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const busy = useRef(false);
  const drafts = useLiveQuery(() => voiceDb.drafts.orderBy('createdAt').toArray(), []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; opening.current?.abort(); capture.current?.stop(); };
  }, []);
  useEffect(() => {
    if (!confirming) return;
    safeAction.current?.focus();
    // A second tap from the gesture that opened the question must never save.
    const timer = setTimeout(() => setArmed(true), 600);
    return () => clearTimeout(timer);
  }, [confirming]);

  function setMode(next: Mode) {
    modeRef.current = next;
    renderMode(next);
  }
  function askToFinish() {
    if (!['opening', 'recording', 'paused'].includes(modeRef.current) || confirming) return;
    setArmed(false); setConfirming(true);
  }
  function stay() {
    setConfirming(false); setArmed(false);
    requestAnimationFrame(() => stopButton.current?.focus());
  }
  function dismiss(reason: DismissReason) {
    if (modeRef.current === 'idle') { onClose(); return; }
    if (reason === 'backdrop' || modeRef.current === 'saving' || modeRef.current === 'stopping') return;
    if (confirming) stay(); else askToFinish();
  }
  function finish() {
    if (!armed || !confirming) return;
    if (modeRef.current === 'opening') {
      setMode('stopping');
      opening.current?.abort();
      onClose();
      return;
    }
    if (modeRef.current !== 'recording' && modeRef.current !== 'paused') return;
    saveRequested.current = true;
    setMode('stopping'); setConfirming(false); capture.current?.stop();
  }

  async function deliver(id: string) {
    const recording = await readVoiceDraft(id);
    await onSave(recording);
    await clearVoiceDraft(id);
    onClose();
  }
  async function perform(work: () => Promise<void>) {
    if (busy.current) return;
    busy.current = true;
    setMessage('');
    try { await work(); }
    catch (error) { if (mounted.current) setMessage(explain(error)); }
    finally {
      busy.current = false;
      if (mounted.current) { setMode('idle'); setConfirming(false); setId(''); }
    }
  }
  function record() {
    void perform(async () => {
      setMode('opening'); setDuration(0); setWakeHeld(false);
      saveRequested.current = false;
      const controller = new AbortController();
      opening.current = controller;
      const draft = newVoiceDraft();
      setId(draft.id);
      await withDraft(draft.id, async () => {
        let finished!: (notice: string) => void;
        const stopped = new Promise<string>(resolve => { finished = resolve; });
        const session = await startVoiceCapture(setDuration, (_id, notice) => finished(notice), draft, setWakeHeld, controller.signal);
        opening.current = null;
        capture.current = session;
        if (mounted.current && !controller.signal.aborted) {
          // A permission prompt can finish while its cancellation question is open.
          // Starting a recording requires a fresh confirmation before stopping it.
          setConfirming(false);
          setMode('recording');
        } else session.stop();
        const notice = await stopped;
        capture.current = null;
        if (!mounted.current) return;
        setConfirming(false); setMode('saving');
        if (notice) setMessage(notice);
        if (saveRequested.current && (await voiceDb.drafts.get(draft.id))?.size) await deliver(draft.id);
      });
    });
  }
  function saveImported(file: File) {
    void perform(async () => {
      setMode('saving');
      const { inspectVoiceWave } = await import('./voiceTranscription');
      const wave = await inspectVoiceWave(file);
      const duration = Math.round(wave.bytes / (wave.channels * 2 * wave.rate) * 1000);
      const imported = await importVoice(file, duration);
      setId(imported);
      await withDraft(imported, () => deliver(imported));
    });
  }
  return <Modal title="Голосовое сообщение" voice onClose={dismiss}><section className="voice-recorder" aria-label="Голосовое сообщение">
    <div className="voice-controls">
      {mode === 'recording' || mode === 'paused'
        ? <>
          <button ref={stopButton} disabled={confirming} className="secondary voice-button is-recording" type="button" onClick={askToFinish}><Square size={16}/> Остановить · {clock(duration)}</button>
          <button className="secondary" disabled={confirming} type="button" onClick={() => {
            const paused = mode !== 'paused'; capture.current?.pause(paused); setMode(paused ? 'paused' : 'recording');
          }}>{mode === 'paused' ? <><Play size={16}/>Продолжить</> : <><Pause size={16}/>Пауза</>}</button>
        </>
        : <button type="button" className="secondary voice-button" disabled={mode !== 'idle'} onClick={record}><Mic size={16}/>{mode === 'opening' ? 'Открываю микрофон…' : mode === 'stopping' ? 'Останавливаю…' : mode === 'saving' ? 'Сохраняю…' : 'Записать голос'}</button>}
      {mode === 'idle' && <button type="button" className="secondary voice-file-button" onClick={() => input.current?.click()}><FileAudio size={16}/> Выбрать WAV</button>}
      <input ref={input} hidden type="file" accept=".wav,audio/wav,audio/x-wav" aria-label="Выбрать WAV для расшифровки" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = ''; if (file) saveImported(file);
      }}/>
    </div>
    {confirming && <section className="voice-confirm" aria-labelledby="voice-confirm-title">
      <h3 id="voice-confirm-title">{mode === 'opening' ? 'Отменить открытие микрофона?' : 'Завершить запись?'}</h3>
      <p>{mode === 'opening' ? 'Ожидаем разрешение на доступ к микрофону.' : mode === 'paused' ? 'Запись остаётся на паузе.' : 'Микрофон продолжает записывать.'}</p>
      <div className="voice-controls">
        <button ref={safeAction} className="secondary" type="button" onClick={stay}>{mode === 'opening' ? 'Дождаться микрофона' : 'Вернуться к записи'}</button>
        <button className="primary" type="button" disabled={!armed} onClick={event => { if (event.detail <= 1) finish(); }}>{mode === 'opening' ? 'Отменить открытие' : 'Завершить и сохранить'}</button>
      </div>
    </section>}
    {!confirming && mode === 'recording' && <p role="status">Идёт запись. Можно делать паузы в речи.</p>}
    {!confirming && mode === 'paused' && <p role="status">Запись на паузе. Микрофон отключён от записи.</p>}
    {(mode === 'recording' || mode === 'paused') && !wakeHeld && <p>Оставьте приложение открытым и экран включённым до конца записи.</p>}
    {message && <p role="status">{message}</p>}
    {drafts?.filter(draft => draft.id !== id).map(draft =>
      <button type="button" className="secondary" key={draft.id} disabled={mode !== 'idle'} onClick={() => void perform(async () => {
        setMode('saving'); setId(draft.id); await withDraft(draft.id, () => deliver(draft.id));
      })}>Сохранить черновик · {clock(draft.durationMs)} · {new Date(draft.createdAt).toLocaleString('ru')}</button>
    )}
  </section></Modal>;
}
