import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export type DismissReason = 'backdrop' | 'close' | 'cancel';
export function Modal({ title, onClose, children, voice, closeDisabled }: {
  title: string; onClose: (reason: DismissReason) => void; children: ReactNode; voice?: boolean;
  closeDisabled?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  useLayoutEffect(() => {
    // У повторного Escape нативное событие cancel может оказаться неотменяемым.
    // При блокировке активной кнопки браузер переносит фокус на body.
    function escape(event: KeyboardEvent) {
      const dialog = ref.current;
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !dialog?.open) return;
      if (event.target !== document.body && !(event.target instanceof Node && dialog.contains(event.target))) return;
      event.preventDefault();
      if (!closeDisabled && !event.repeat) onClose('cancel');
    }
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [closeDisabled, onClose]);
  return <dialog ref={ref} className="modal" data-voice-dialog={voice || undefined} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!closeDisabled) onClose('cancel'); }}
    onClick={event => {
      if (closeDisabled || event.target !== event.currentTarget) return;
      const {left, top, right, bottom} = event.currentTarget.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) onClose('backdrop');
    }}>
    <div className="modal-header"><h2 id={titleId}>{title}</h2><button className="icon-button" type="button" disabled={closeDisabled} aria-label="Закрыть" onClick={() => onClose('close')}><X size={21}/></button></div>
    {children}
  </dialog>;
}
