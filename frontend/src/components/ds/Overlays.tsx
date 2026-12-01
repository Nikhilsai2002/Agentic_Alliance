import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import * as RadixDialog from "@radix-ui/react-dialog";
import { AlertCircle, CheckCircle2, X } from "lucide-react";

export function Modal({
  title,
  open,
  onClose,
  children,
  footer,
  maxWidth = "max-w-2xl",
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: string;
}) {
  return (
    <RadixDialog.Root open={open} onOpenChange={(v) => !v && onClose()}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-[70] bg-slate-950/55 backdrop-blur-sm" />
        <RadixDialog.Content
          className={`fixed left-1/2 top-1/2 z-[75] w-[94vw] ${maxWidth} -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[color:var(--line)] bg-surface text-ink shadow-glass focus:outline-none overflow-hidden`}
        >
          <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[color:var(--line)]">
            <RadixDialog.Title className="text-base font-bold text-ink m-0">{title}</RadixDialog.Title>
            <RadixDialog.Close asChild>
              <button
                type="button"
                aria-label="Close dialog"
                className="p-1.5 rounded-lg text-ink-2 hover:bg-surface-2 hover:text-ink transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </RadixDialog.Close>
          </div>
          <div className="p-5 max-h-[72vh] overflow-y-auto">{children}</div>
          {footer && (
            <div className="px-5 py-3.5 border-t border-[color:var(--line)] bg-surface-2/50 flex items-center justify-end gap-2">
              {footer}
            </div>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export function Drawer({
  title,
  subtitle,
  open,
  onClose,
  children,
  footer,
}: {
  title: string;
  subtitle?: ReactNode;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <RadixDialog.Root open={open} onOpenChange={(v) => !v && onClose()}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-[70] bg-slate-950/55 backdrop-blur-sm" />
        <RadixDialog.Content className="fixed right-0 top-0 bottom-0 z-[75] w-full max-w-xl bg-surface text-ink border-l border-[color:var(--line)] shadow-glass flex flex-col focus:outline-none">
          <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-[color:var(--line)]">
            <div>
              <RadixDialog.Title className="text-base font-bold text-ink m-0">{title}</RadixDialog.Title>
              {subtitle && <div className="text-xs text-ink-2 mt-0.5">{subtitle}</div>}
            </div>
            <RadixDialog.Close asChild>
              <button
                type="button"
                aria-label="Close drawer"
                className="p-1.5 rounded-lg text-ink-2 hover:bg-surface-2 hover:text-ink transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </RadixDialog.Close>
          </div>
          <div className="p-5 flex-1 overflow-y-auto space-y-4">{children}</div>
          {footer && (
            <div className="px-5 py-3.5 border-t border-[color:var(--line)] bg-surface-2/60 flex items-center justify-end gap-2">
              {footer}
            </div>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

export function Tabs({
  tabs,
  active,
  onChange,
}: {
  tabs: { id: string; label: string; count?: number }[];
  active: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="flex items-center gap-1 border-b border-[color:var(--line)] mb-4 overflow-x-auto" role="tablist">
      {tabs.map((t) => {
        const isOn = active === t.id;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={isOn}
            onClick={() => onChange(t.id)}
            className={`px-3.5 py-2.5 text-sm font-semibold whitespace-nowrap border-b-2 -mb-[1px] transition-colors ${
              isOn
                ? "border-[var(--role-accent)] text-role"
                : "border-transparent text-ink-2 hover:text-ink"
            }`}
          >
            {t.label}
            {t.count != null && (
              <span className="ml-1.5 px-2 py-0.5 rounded-full text-xs bg-surface-2 text-ink-2 tabular-nums">
                {t.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

interface Toast {
  id: number;
  kind: "ok" | "error";
  text: string;
}
const ToastCtx = createContext<(kind: Toast["kind"], text: string) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast["kind"], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 7000 : 4000);
  }, []);

  return (
    <ToastCtx.Provider value={push}>
      {children}
      {/* Sits above the floating assistant button (bottom-right) */}
      <div className="fixed right-4 bottom-24 z-[85] flex flex-col gap-2 max-w-sm" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.kind === "error" ? "alert" : "status"}
            className={`rounded-xl px-4 py-3 shadow-glass border flex items-center gap-2.5 text-sm font-medium backdrop-blur-md ${
              t.kind === "error"
                ? "bg-[var(--red-soft)] border-[var(--red-border)] text-[var(--red-text)]"
                : "bg-surface border-[color:var(--line)] border-l-4 border-l-[#12B76A] text-ink"
            }`}
          >
            {t.kind === "error" ? (
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-[#12B76A] shrink-0" aria-hidden="true" />
            )}
            <span>{t.text}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);
