import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export type DismissReason = 'backdrop' | 'close' | 'cancel';
export function Modal({ title, onClose, children, voice }: {
  title: string; onClose: (reason: DismissReason) => void; children: ReactNode; voice?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} className="modal" data-voice-dialog={voice || undefined}
    onCancel={event => { event.preventDefault(); onClose('cancel'); }}
    onClick={event => { if (event.target === ref.current) onClose('backdrop'); }}>
    <div className="modal-header"><h2>{title}</h2><button className="icon-button" aria-label="Закрыть" onClick={() => onClose('close')}><X size={21}/></button></div>
    {children}
  </dialog>;
}
