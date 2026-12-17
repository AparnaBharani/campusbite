import { lazy, Suspense } from 'react';
import type { CampusGeoJSON, LiveSnapshot, Order } from '../types';

const Campus3DMap = lazy(() => import('./Campus3DMap'));

interface Props {
  token: string;
  campus: CampusGeoJSON | null;
  live: LiveSnapshot | null;
  orders?: Order[];
  focusOrderId?: string;
  onlyRiderId?: string | null;
  hideUnassignedRiders?: boolean;
  previewCanteen?: string;
  previewDestination?: string;
  className?: string;
}

export default function LazyCampus3DMap(props: Props) {
  return (
    <Suspense
      fallback={
        <div className={`map-shell animate-pulse bg-gradient-to-br from-slate-100 via-slate-200 to-slate-100 ${props.className ?? ''}`}>
          <div className="grid h-full place-items-center text-xs font-extrabold text-swiggy-slate">
            Loading 3D campus map…
          </div>
        </div>
      }
    >
      <Campus3DMap {...props} />
    </Suspense>
  );
}
