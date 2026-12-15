import { useState } from 'react';

export type SortOption = 'relevance' | 'rating_desc' | 'prep_asc' | 'price_asc' | 'price_desc';
export type PriceBucket = 'all' | 'under_60' | '60_100' | 'above_90';

export interface SwiggyFilterState {
  diet: 'all' | 'veg' | 'nonveg';
  sortBy: SortOption;
  minRating: 0 | 4.0 | 4.5;
  maxPrep: 0 | 3 | 5;
  priceBucket: PriceBucket;
  bestsellerOnly: boolean;
}

interface Props {
  open: boolean;
  value: SwiggyFilterState;
  onChange: (next: SwiggyFilterState) => void;
  onClearAll: () => void;
  onClose: () => void;
  resultCount: number;
}

const tabs = [
  { id: 'sort', label: 'Sort' },
  { id: 'diet', label: 'Veg / Non-Veg' },
  { id: 'rating', label: 'Ratings' },
  { id: 'prep', label: 'Delivery Speed' },
  { id: 'price', label: 'Cost / Price' },
] as const;

type ModalTab = (typeof tabs)[number]['id'];

export default function SwiggyFiltersModal({ open, value, onChange, onClearAll, onClose, resultCount }: Props) {
  const [activeTab, setActiveTab] = useState<ModalTab>('sort');
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-[2px] sm:items-center sm:p-4">
      <div className="w-full max-w-xl overflow-hidden rounded-t-3xl bg-white shadow-lift sm:rounded-3xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h2 className="font-display text-lg font-extrabold text-swiggy-ink">Filter &amp; Sort</h2>
          <button
            type="button"
            aria-label="Close filters"
            onClick={onClose}
            className="grid h-8 w-8 place-items-center rounded-full bg-slate-100 text-sm font-extrabold text-slate-600 hover:bg-slate-200"
          >
            ✕
          </button>
        </div>

        <div className="grid min-h-[290px] grid-cols-[140px_1fr] sm:grid-cols-[170px_1fr]">
          <nav className="border-r border-slate-100 bg-slate-50/70 py-2">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`relative block w-full px-4 py-3 text-left text-xs font-extrabold transition ${
                  activeTab === t.id
                    ? 'bg-white text-swiggy-orange'
                    : 'text-swiggy-charcoal hover:bg-white/60'
                }`}
              >
                {activeTab === t.id && (
                  <span className="absolute inset-y-2 left-0 w-1 rounded-r-full bg-swiggy-orange" />
                )}
                {t.label}
              </button>
            ))}
          </nav>

          <div className="space-y-2.5 p-5">
            {activeTab === 'sort' && (
              <>
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-swiggy-slate">Sort by</div>
                {(
                  [
                    ['relevance', 'Relevance (Default)'],
                    ['rating_desc', 'Rating: High to Low'],
                    ['prep_asc', 'Delivery Time (Fastest Prep)'],
                    ['price_asc', 'Cost: Low to High'],
                    ['price_desc', 'Cost: High to Low'],
                  ] as const
                ).map(([opt, label]) => (
                  <label key={opt} className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-xs font-bold text-swiggy-ink hover:bg-orange-50/60">
                    <input
                      type="radio"
                      name="swiggy-sort"
                      checked={value.sortBy === opt}
                      onChange={() => onChange({ ...value, sortBy: opt })}
                      className="accent-[#ff5200]"
                    />
                    {label}
                  </label>
                ))}
              </>
            )}

            {activeTab === 'diet' && (
              <>
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-swiggy-slate">Veg / Non-Veg Preference</div>
                {(
                  [
                    ['all', 'All Items (Veg & Non-Veg)'],
                    ['veg', 'Pure Veg Only'],
                    ['nonveg', 'Non-Veg Only'],
                  ] as const
                ).map(([opt, label]) => (
                  <label key={opt} className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-xs font-bold text-swiggy-ink hover:bg-orange-50/60">
                    <input
                      type="radio"
                      name="swiggy-diet"
                      checked={value.diet === opt}
                      onChange={() => onChange({ ...value, diet: opt })}
                      className="accent-[#ff5200]"
                    />
                    {label}
                  </label>
                ))}
                <label className="mt-2 flex cursor-pointer items-center gap-3 rounded-xl border border-slate-100 px-3 py-2.5 text-xs font-bold text-swiggy-ink hover:bg-orange-50/60">
                  <input
                    type="checkbox"
                    checked={value.bestsellerOnly}
                    onChange={(e) => onChange({ ...value, bestsellerOnly: e.target.checked })}
                    className="accent-[#ff5200]"
                  />
                  Bestsellers Only (★ 4.6+)
                </label>
              </>
            )}

            {activeTab === 'rating' && (
              <>
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-swiggy-slate">Minimum Rating</div>
                {(
                  [
                    [0, 'Any Rating'],
                    [4.0, 'Ratings 4.0+'],
                    [4.5, 'Ratings 4.5+'],
                  ] as const
                ).map(([opt, label]) => (
                  <label key={opt} className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-xs font-bold text-swiggy-ink hover:bg-orange-50/60">
                    <input
                      type="radio"
                      name="swiggy-rating"
                      checked={value.minRating === opt}
                      onChange={() => onChange({ ...value, minRating: opt })}
                      className="accent-[#ff5200]"
                    />
                    {label}
                  </label>
                ))}
              </>
            )}

            {activeTab === 'prep' && (
              <>
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-swiggy-slate">Kitchen Prep Speed</div>
                {(
                  [
                    [0, 'All Prep Times'],
                    [3, 'Express Counter (≤ 3 mins)'],
                    [5, 'Fast Delivery (≤ 5 mins)'],
                  ] as const
                ).map(([opt, label]) => (
                  <label key={opt} className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-xs font-bold text-swiggy-ink hover:bg-orange-50/60">
                    <input
                      type="radio"
                      name="swiggy-prep"
                      checked={value.maxPrep === opt}
                      onChange={() => onChange({ ...value, maxPrep: opt })}
                      className="accent-[#ff5200]"
                    />
                    {label}
                  </label>
                ))}
              </>
            )}

            {activeTab === 'price' && (
              <>
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-swiggy-slate">Price Bracket</div>
                {(
                  [
                    ['all', 'All Prices'],
                    ['under_60', 'Less than ₹60'],
                    ['60_100', '₹60 – ₹100'],
                    ['above_90', 'Hearty Picks (> ₹90)'],
                  ] as const
                ).map(([opt, label]) => (
                  <label key={opt} className="flex cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-xs font-bold text-swiggy-ink hover:bg-orange-50/60">
                    <input
                      type="radio"
                      name="swiggy-price"
                      checked={value.priceBucket === opt}
                      onChange={() => onChange({ ...value, priceBucket: opt })}
                      className="accent-[#ff5200]"
                    />
                    {label}
                  </label>
                ))}
              </>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50 px-6 py-3.5">
          <button
            type="button"
            onClick={onClearAll}
            className="text-xs font-extrabold text-swiggy-orange hover:underline"
          >
            Clear Filters
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-swiggy-orange px-5 py-2.5 text-xs font-extrabold text-white shadow-sm hover:bg-[#e64800]"
          >
            Show {resultCount} {resultCount === 1 ? 'Dish' : 'Dishes'}
          </button>
        </div>
      </div>
    </div>
  );
}
