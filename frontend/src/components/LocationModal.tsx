import { useMemo, useState } from 'react';

export interface GroupedDestinations {
  label: string;
  places: string[];
}

export function groupDestinations(places: string[]): GroupedDestinations[] {
  const gates: string[] = [];
  const hostels: string[] = [];
  const academic: string[] = [];
  const facilities: string[] = [];

  for (const place of places) {
    const low = place.toLowerCase();
    if (low.includes('gate')) {
      gates.push(place);
    } else if (low.includes('bhavanam') || low.includes('hostel')) {
      hostels.push(place);
    } else if (
      low.includes('academic')
      || low.includes('school of business')
      || low.includes('library')
      || low.includes('lab')
      || low.includes('research')
      || low.includes('workshop')
      || low.includes('corporate')
    ) {
      academic.push(place);
    } else {
      facilities.push(place);
    }
  }

  return [
    { label: 'Hostels & Bhavanams', places: hostels },
    { label: 'Hostel & Campus Gates', places: gates },
    { label: 'Academic Blocks & Labs', places: academic },
    { label: 'Campus Facilities', places: facilities },
  ].filter((g) => g.places.length > 0);
}

interface Props {
  open: boolean;
  places: string[];
  selected: string;
  onSelect: (place: string) => void;
  onClose: () => void;
}

export default function LocationModal({ open, places, selected, onSelect, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [activeGroup, setActiveGroup] = useState('All');

  const grouped = useMemo(() => groupDestinations(places), [places]);
  const visibleGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return grouped
      .filter((g) => activeGroup === 'All' || g.label === activeGroup)
      .map((g) => ({
        ...g,
        places: g.places.filter((p) => !q || p.toLowerCase().includes(q)),
      }))
      .filter((g) => g.places.length > 0);
  }, [grouped, query, activeGroup]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-swiggy-ink/60 p-4 backdrop-blur-sm"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section role="dialog" aria-modal="true" aria-labelledby="loc-modal-title" className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-100 bg-swiggy-ink px-6 py-4 text-white">
          <div>
            <div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">Amrita Ettimadai · {places.length} Landmarks</div>
            <h2 id="loc-modal-title" className="mt-1 font-display text-lg font-extrabold">Choose Delivery Location</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close location modal" className="grid h-8 w-8 place-items-center rounded-full bg-white/10 text-lg text-white hover:bg-white/20">
            ×
          </button>
        </header>

        <div className="border-b border-slate-100 p-5">
          <div className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 focus-within:border-swiggy-orange focus-within:bg-white">
            <span className="text-swiggy-orange">📍</span>
            <input
              type="search"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search bhavanam, gate, academic block, library, clinic…"
              className="w-full bg-transparent text-sm font-semibold text-swiggy-ink outline-none"
            />
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {['All', ...grouped.map((g) => g.label)].map((label) => (
              <button
                key={label}
                type="button"
                onClick={() => setActiveGroup(label)}
                className={`rounded-full px-3 py-1 text-[11px] font-extrabold transition ${
                  activeGroup === label ? 'bg-swiggy-orange text-white' : 'bg-swiggy-surface text-swiggy-charcoal hover:bg-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-5 overflow-y-auto p-5">
          {visibleGroups.map((group) => (
            <div key={group.label}>
              <h3 className="text-[11px] font-extrabold uppercase tracking-wider text-swiggy-slate">{group.label} ({group.places.length})</h3>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {group.places.map((place) => {
                  const isSelected = place === selected;
                  return (
                    <button
                      key={place}
                      type="button"
                      onClick={() => {
                        onSelect(place);
                        onClose();
                      }}
                      className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-left text-xs font-bold transition ${
                        isSelected
                          ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange'
                          : 'border-slate-200 bg-white text-swiggy-ink hover:border-orange-200 hover:bg-orange-50/40'
                      }`}
                    >
                      <span className="truncate">{place}</span>
                      {isSelected && <span className="ml-2 shrink-0 text-[10px] font-extrabold">SELECTED</span>}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
          {!visibleGroups.length && <p className="py-6 text-center text-xs text-swiggy-slate">No campus locations match &ldquo;{query}&rdquo;.</p>}
        </div>
      </section>
    </div>
  );
}
