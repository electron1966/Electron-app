import { createContext, useCallback, useContext, useState } from 'react';
import { CheckCircle2, XCircle, Info, X } from 'lucide-react';

const ToastContext = createContext(() => {});
const ICON = { success: CheckCircle2, error: XCircle, info: Info };
const TONE = { success: 'border-up/40', error: 'border-down/50', info: 'border-accent/40' };

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const dismiss = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const toast = useCallback(
    (text, tone = 'info') => {
      const id = Math.random().toString(36).slice(2);
      setToasts((t) => [...t.slice(-3), { id, text, tone }]);
      setTimeout(() => dismiss(id), tone === 'error' ? 8000 : 5000);
    },
    [dismiss]
  );
  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-80 flex-col gap-2" aria-live="polite">
        {toasts.map((t) => {
          const Icon = ICON[t.tone] ?? Info;
          return (
            <div key={t.id} role="status" className={`pointer-events-auto flex items-start gap-2 rounded-lg border bg-panel-2 p-3 text-sm shadow-xl ${TONE[t.tone]}`}>
              <Icon size={16} className={`mt-0.5 shrink-0 ${t.tone === 'error' ? 'text-down' : t.tone === 'success' ? 'text-up' : 'text-accent'}`} />
              <span className="flex-1">{t.text}</span>
              <button onClick={() => dismiss(t.id)} className="text-muted hover:text-text" aria-label="Dismiss">
                <X size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
