import { useMemo, useState } from 'react';
import type { DishAddon, MenuItem } from '../types';
import { VegBadge } from './SwiggyBrand';

interface Props {
  item: MenuItem | null;
  onAdd: (item: MenuItem, variantLabel: string | undefined, addons: DishAddon[]) => void;
  onClose: () => void;
}

export default function DishCustomizeModal({ item, onAdd, onClose }: Props) {
  const variants = item?.variants ?? [];
  const addons = item?.addons ?? [];
  const [selectedVariant, setSelectedVariant] = useState<string>(() => variants[0]?.label ?? '');
  const [selectedAddons, setSelectedAddons] = useState<Record<string, boolean>>({});

  const variantObj = useMemo(
    () => variants.find((v) => v.label === selectedVariant) ?? variants[0] ?? null,
    [variants, selectedVariant],
  );
  const chosenAddons = useMemo(
    () => addons.filter((a) => selectedAddons[a.name]),
    [addons, selectedAddons],
  );

  if (!item) return null;

  const totalUnitPrice = item.price
    + (variantObj?.price_delta ?? 0)
    + chosenAddons.reduce((sum, a) => sum + a.price, 0);

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-swiggy-ink/60 p-4 backdrop-blur-sm"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <section role="dialog" aria-modal="true" aria-labelledby="customise-title" className="w-full max-w-md overflow-hidden rounded-3xl bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-100 bg-slate-50 px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <VegBadge vegetarian={item.vegetarian} />
              <span className="text-[11px] font-bold text-swiggy-slate">{item.canteen} · ₹{item.price} base</span>
            </div>
            <h2 id="customise-title" className="mt-1 font-display text-lg font-extrabold text-swiggy-ink">
              Customise {item.name}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close customisation modal"
            className="grid h-8 w-8 place-items-center rounded-full bg-white text-lg text-swiggy-charcoal shadow-sm hover:bg-slate-200"
          >
            ×
          </button>
        </header>

        <div className="max-h-[65vh] space-y-5 overflow-y-auto p-5">
          {variants.length > 0 && (
            <div>
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-swiggy-ink">Preparation &amp; Portion</h3>
                <span className="rounded bg-orange-50 px-2 py-0.5 text-[10px] font-extrabold text-swiggy-orange">Required (1)</span>
              </div>
              <div className="mt-2.5 space-y-2">
                {variants.map((v) => {
                  const active = (variantObj?.label ?? '') === v.label;
                  return (
                    <label
                      key={v.label}
                      className={`flex cursor-pointer items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs transition ${
                        active ? 'border-swiggy-orange bg-orange-50/70 font-extrabold text-swiggy-ink' : 'border-slate-200 bg-white font-semibold text-swiggy-charcoal hover:bg-slate-50'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <input
                          type="radio"
                          name="dish-variant"
                          checked={active}
                          onChange={() => setSelectedVariant(v.label)}
                          className="accent-swiggy-orange"
                        />
                        <span>{v.label}</span>
                      </span>
                      <span className="font-extrabold text-swiggy-ink">
                        {v.price_delta > 0 ? `+₹${v.price_delta}` : 'Included'}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {addons.length > 0 && (
            <div>
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-swiggy-ink">Add-ons &amp; Extras</h3>
                <span className="text-[10px] font-bold text-swiggy-slate">Optional</span>
              </div>
              <div className="mt-2.5 space-y-2">
                {addons.map((a) => {
                  const checked = Boolean(selectedAddons[a.name]);
                  return (
                    <label
                      key={a.name}
                      className={`flex cursor-pointer items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs transition ${
                        checked ? 'border-swiggy-green bg-emerald-50/70 font-extrabold text-swiggy-ink' : 'border-slate-200 bg-white font-semibold text-swiggy-charcoal hover:bg-slate-50'
                      }`}
                    >
                      <span className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => setSelectedAddons((prev) => ({ ...prev, [a.name]: e.target.checked }))}
                          className="accent-swiggy-green"
                        />
                        <span>{a.name}</span>
                      </span>
                      <span className="font-extrabold text-swiggy-ink">{a.price > 0 ? `+₹${a.price}` : 'Free'}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-slate-100 bg-white px-5 py-4">
          <div className="text-xs">
            <div className="text-[10px] font-bold uppercase text-swiggy-slate">Item Total</div>
            <div className="text-base font-extrabold text-swiggy-ink">₹{totalUnitPrice}</div>
          </div>
          <button
            type="button"
            onClick={() => {
              onAdd(item, variantObj?.label, chosenAddons);
              onClose();
            }}
            className="rounded-xl bg-swiggy-green px-6 py-3 text-xs font-extrabold uppercase tracking-wider text-white shadow-sm transition hover:bg-[#158a5e]"
          >
            Add Item · ₹{totalUnitPrice}
          </button>
        </footer>
      </section>
    </div>
  );
}
