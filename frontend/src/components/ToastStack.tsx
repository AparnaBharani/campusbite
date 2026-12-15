export interface ToastItem {
  id: string;
  title: string;
  message?: string;
  tone?: 'info' | 'success' | 'warning';
}

export default function ToastStack({ items, onDismiss }: { items: ToastItem[]; onDismiss: (id: string) => void }) {
  if (!items.length) return null;
  return (
    <div aria-live="polite" className="fixed bottom-5 right-5 z-[70] flex w-full max-w-sm flex-col gap-2.5 px-4 sm:px-0">
      {items.map((item) => {
        const toneCls =
          item.tone === 'success'
            ? 'border-emerald-200 bg-emerald-950 text-white'
            : item.tone === 'warning'
              ? 'border-amber-300 bg-amber-950 text-amber-50'
              : 'border-slate-700 bg-swiggy-ink text-white';
        return (
          <div key={item.id} className={`flex items-start justify-between gap-3 rounded-2xl border p-3.5 shadow-2xl ${toneCls}`}>
            <div className="min-w-0">
              <div className="text-xs font-extrabold">{item.title}</div>
              {item.message && <p className="mt-0.5 text-[11px] opacity-85">{item.message}</p>}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(item.id)}
              aria-label="Dismiss notification"
              className="rounded-lg px-1.5 py-0.5 text-xs font-extrabold opacity-75 hover:opacity-100"
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
