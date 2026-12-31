import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { ApplyResult, BoxKind, LiveState, Me } from '../shared/types.ts';
import { BOX_LABEL } from '../shared/types.ts';
import { ApiError, api } from './api.ts';

export const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const PATHS = {
  directv: 'M4 5a11 11 0 0 0 15 15L4 5Zm7.5 7.500L16 8m1-4a4 4 0 0 1 3 3M6 15l-2 5h6',
  everpass: 'M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4V8Zm11-2v12',
  roku: 'M3 6h18v11H3V6Zm7 3 5 2.500L10 14V9ZM8 20h8',
  power: 'M12 3v9M6.5 6.500a8 8 0 1 0 11 0',
  undo: 'M4 9h10a6 6 0 0 1 0 12h-3M4 9l5-5M4 9l5 5',
  search: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13ZM15.5 15.5 21 21',
  close: 'M5 5l14 14M19 5 5 19',
  speaker: 'M4 9v6h4l5 4V5L8 9H4Zm12 0a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12',
  alert: 'M12 3 2 21h20L12 3Zm0 7v5m0 3v.01',
  tv: 'M3 5h18v12H3V5Zm5 16h8',
  games: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Zm0 0c-3 3-3 15 0 18m0-18c3 3 3 15 0 18M3 12h18',
  presets: 'M4 5h7v6H4V5Zm9 0h7v6h-7V5ZM4 13h7v6H4v-6Zm9 0h7v6h-7v-6Z',
  more: 'M4 7h16M4 12h16M4 17h16',
  check: 'm4 12 6 6L20 6',
  back: 'M15 5l-7 7 7 7',
};
export type IconName = keyof typeof PATHS;

export const Icon = ({ name, size = 20 }: { name: IconName; size?: number }) => (
  <svg className={`icon icon-${name}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const SourceTag = ({ kind, extra }: { kind: BoxKind; extra?: string }) => (
  <span className={`source source-${kind}`}>
    <Icon name={kind} size={16} />
    {BOX_LABEL[kind]}
    {extra ? ` ${extra}` : ''}
  </span>
);

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => {
    const el = ref.current!;
    if (!el.open) el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? 'dialog wide' : 'dialog'}
      aria-labelledby={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id={label}>{title}</h2>
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export const Check = ({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) => (
  <label className="check">
    <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    <span>{label}</span>
  </label>
);

/** Runs a save, shows what went wrong in place, and blocks double taps. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, note: error && <p className="error" role="alert">{error}</p> };
}

interface Toast {
  text: string;
  bad: boolean;
  undo: string | null;
}

export interface AppContext {
  me: Me;
  snapshot: LiveState;
  /** Sends a command, asking first if the building's sound may change. True when it was sent. */
  command: (url: string, body: object, done: string) => Promise<boolean>;
  notify: (text: string, bad?: boolean) => void;
  refreshSession: () => void;
}

export const Ctx = createContext<AppContext | null>(null);
export const useApp = () => useContext(Ctx)!;

/** Commands, toasts and the sound warning, shared by every page. */
export function useCommands() {
  const [toast, setToast] = useState<Toast | null>(null);
  const [ask, setAsk] = useState<{ text: string; answer: (yes: boolean) => void } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const show = (next: Toast) => {
    clearTimeout(timer.current);
    setToast(next);
    timer.current = setTimeout(() => setToast(null), next.undo ? 8000 : 5000);
  };
  const notify = (text: string, bad = false) => show({ text, bad, undo: null });

  const command: AppContext['command'] = async (url, body, done) => {
    const send = (confirmAudio: boolean) => api<ApplyResult>('POST', url, { ...body, confirmAudio });
    try {
      let result: ApplyResult;
      try {
        result = await send(false);
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== 'confirm_audio') throw err;
        const yes = await new Promise<boolean>((answer) => setAsk({ text: err.message, answer }));
        setAsk(null);
        if (!yes) return false;
        result = await send(true);
      }
      const { skipped } = result;
      const text = result.applied === 0 && !skipped.length ? 'Everything already matches.' : done;
      const left = skipped.length ? ` Left alone: ${skipped.map((s) => `${s.screen} (${s.reason})`).join(', ')}.` : '';
      show({ text: text + left, bad: skipped.length > 0, undo: result.batchId });
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Something went wrong. Try again.', true);
      return false;
    }
  };

  const layer = (
    <>
      <div className="toast-area" role="status">
        {toast && (
          <div className={toast.bad ? 'toast bad' : 'toast'}>
            <span>{toast.text}</span>
            {toast.undo && (
              <button type="button" onClick={() => void command(`/api/undo/${toast.undo}`, {}, 'Undone.')}>
                Undo
              </button>
            )}
          </div>
        )}
      </div>
      {ask && (
        <Dialog title="This may change the sound" onClose={() => ask.answer(false)}>
          <p className="with-icon">
            <Icon name="speaker" size={28} />
            {ask.text}
          </p>
          <footer>
            <button type="button" onClick={() => ask.answer(false)}>Leave it</button>
            <button type="button" className="primary" onClick={() => ask.answer(true)}>Change it</button>
          </footer>
        </Dialog>
      )}
    </>
  );
  return { command, notify, layer };
}
