import { useMemo, useState } from 'react';
import { distance, point } from '@turf/turf';
import type { SavedAddress } from '../types';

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
  destinationCoords?: Record<string, [number, number]>;
  selected: string;
  savedAddresses?: SavedAddress[];
  onSaveAddress?: (payload: { label: string; landmark: string; note: string }) => Promise<void>;
  onDeleteAddress?: (addrId: string) => Promise<void>;
  onSelect: (place: string, note?: string) => void;
  onClose: () => void;
}

export default function LocationModal({
  open,
  places,
  destinationCoords,
  selected,
  savedAddresses = [],
  onSaveAddress,
  onDeleteAddress,
  onSelect,
  onClose,
}: Props) {
  const [query, setQuery] = useState('');
  const [activeGroup, setActiveGroup] = useState('All');
  const [gpsStatus, setGpsStatus] = useState('');
  const [gpsBusy, setGpsBusy] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newLabel, setNewLabel] = useState('Hostel Room');
  const [newNote, setNewNote] = useState('');
  const [savingAddr, setSavingAddr] = useState(false);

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

  function snapToCampusGps() {
    if (!navigator.geolocation) {
      setGpsStatus('Browser GPS is unavailable on this device. Choose a landmark below.');
      return;
    }
    if (!destinationCoords || Object.keys(destinationCoords).length === 0) {
      setGpsStatus('Campus coordinates are still loading; pick a landmark below.');
      return;
    }
    setGpsBusy(true);
    setGpsStatus('Detecting campus GPS coordinates…');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setGpsBusy(false);
        const userPt = point([coords.longitude, coords.latitude]);
        let bestPlace = selected;
        let bestMeters = Infinity;
        for (const [place, coord] of Object.entries(destinationCoords)) {
          const distM = distance(userPt, point(coord), { units: 'meters' });
          if (distM < bestMeters) {
            bestMeters = distM;
            bestPlace = place;
          }
        }
        onSelect(bestPlace);
        if (bestMeters > 2500) {
          setGpsStatus(`Detected off-campus (${Math.round(bestMeters)} m away) — snapped to nearest gate/hub: ${bestPlace}`);
        } else {
          setGpsStatus(`Snapped to ${bestPlace} (${Math.round(bestMeters)} m away)`);
        }
      },
      (err) => {
        setGpsBusy(false);
        setGpsStatus(`GPS unavailable (${err.message}). Select a campus landmark below.`);
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  async function handleSaveAddress() {
    if (!onSaveAddress || !newLabel.trim()) return;
    setSavingAddr(true);
    try {
      await onSaveAddress({ label: newLabel.trim(), landmark: selected, note: newNote.trim() });
      setNewNote('');
      setShowAddForm(false);
    } finally {
      setSavingAddr(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-swiggy-ink/60 p-4 backdrop-blur-sm"
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section role="dialog" aria-modal="true" aria-labelledby="loc-modal-title" className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-100 bg-swiggy-ink px-6 py-4 text-white">
          <div>
            <div className="text-[10px] font-extrabold uppercase tracking-[.16em] text-swiggy-orange">Amrita Ettimadai · {places.length} Landmarks</div>
            <h2 id="loc-modal-title" className="mt-1 font-display text-lg font-extrabold">Choose Delivery Location</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close location modal" className="grid h-8 w-8 place-items-center rounded-full bg-white/10 text-lg text-white hover:bg-white/20">
            ×
          </button>
        </header>

        <div className="space-y-3 border-b border-slate-100 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex min-w-[220px] flex-1 items-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 focus-within:border-swiggy-orange focus-within:bg-white">
              <span className="text-swiggy-orange">📍</span>
              <input
                type="search"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search bhavanam, gate, academic block, library…"
                className="w-full bg-transparent text-sm font-semibold text-swiggy-ink outline-none"
              />
            </div>
            <button
              type="button"
              disabled={gpsBusy}
              onClick={snapToCampusGps}
              className="inline-flex items-center gap-1.5 rounded-2xl border border-swiggy-orange/40 bg-orange-50 px-4 py-2.5 text-xs font-extrabold text-swiggy-orange transition hover:bg-orange-100 disabled:opacity-60"
            >
              <span>◎</span>
              <span>{gpsBusy ? 'Locating…' : 'Use Campus GPS'}</span>
            </button>
          </div>
          {gpsStatus && <p className="text-[11px] font-bold text-swiggy-green">{gpsStatus}</p>}

          {/* Saved Campus Addresses */}
          {(savedAddresses.length > 0 || onSaveAddress) && (
            <div className="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-3">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-swiggy-slate">Saved Addresses</span>
                {onSaveAddress && (
                  <button
                    type="button"
                    onClick={() => setShowAddForm((v) => !v)}
                    className="text-[11px] font-extrabold text-swiggy-orange hover:underline"
                  >
                    {showAddForm ? 'Cancel' : `+ Save "${selected}"`}
                  </button>
                )}
              </div>

              {showAddForm && (
                <div className="mt-2.5 grid gap-2 sm:grid-cols-[130px_1fr_auto]">
                  <select
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-bold text-swiggy-ink"
                  >
                    <option>Hostel Room</option>
                    <option>Academic Block</option>
                    <option>Gate Pickup</option>
                    <option>Home / Fav</option>
                  </select>
                  <input
                    value={newNote}
                    onChange={(e) => setNewNote(e.target.value)}
                    placeholder="Room/Floor note (e.g. Room B-214, Call on arrival)"
                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-swiggy-ink outline-none focus:border-swiggy-orange"
                  />
                  <button
                    type="button"
                    disabled={savingAddr}
                    onClick={() => void handleSaveAddress()}
                    className="rounded-xl bg-swiggy-green px-3.5 py-2 text-xs font-extrabold text-white hover:bg-emerald-700"
                  >
                    {savingAddr ? 'Saving…' : 'Save'}
                  </button>
                </div>
              )}

              {savedAddresses.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {savedAddresses.map((addr) => (
                    <div
                      key={addr.id}
                      className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs ${
                        addr.landmark === selected ? 'border-swiggy-orange bg-orange-50 text-swiggy-orange' : 'border-slate-200 bg-white text-swiggy-ink'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelect(addr.landmark, addr.note || undefined);
                          onClose();
                        }}
                        className="text-left"
                      >
                        <span className="font-extrabold">{addr.label}</span>
                        <span className="ml-1.5 text-[11px] font-medium text-swiggy-slate">
                          · {addr.landmark}{addr.note ? ` (${addr.note})` : ''}
                        </span>
                      </button>
                      {onDeleteAddress && (
                        <button
                          type="button"
                          aria-label={`Delete ${addr.label}`}
                          onClick={() => void onDeleteAddress(addr.id)}
                          className="ml-1 text-[11px] font-bold text-slate-400 hover:text-red-600"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-1.5">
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
