import type { ReactElement } from 'react';

interface DishProps {
  name: string;
  category: string;
  className?: string;
}

function DishSvg({ name, category }: { name: string; category: string }): ReactElement {
  const key = name.toLowerCase();
  if (key.includes('dosa')) {
    return (
      <svg viewBox="0 0 96 80" className="h-20 w-24" aria-hidden="true">
        <ellipse cx="48" cy="52" rx="38" ry="18" fill="#FFF7ED" stroke="#FDBA74" strokeWidth="2.5" />
        <path d="M18 48 C26 22, 68 18, 78 46 Z" fill="#E09132" stroke="#B45309" strokeWidth="2" />
        <path d="M24 46 C36 29, 60 28, 72 45" fill="none" stroke="#FDE68A" strokeWidth="2" strokeLinecap="round" />
        <circle cx="28" cy="56" r="6" fill="#16A34A" />
        <circle cx="44" cy="59" r="6" fill="#EA580C" />
        <circle cx="62" cy="56" r="6" fill="#F8FAFC" stroke="#CBD5E1" strokeWidth="1.5" />
      </svg>
    );
  }
  if (key.includes('roll') || key.includes('parotta')) {
    return (
      <svg viewBox="0 0 96 80" className="h-20 w-24" aria-hidden="true">
        <rect x="14" y="24" width="68" height="32" rx="16" transform="rotate(-12 48 40)" fill="#F3C68F" stroke="#B45309" strokeWidth="2" />
        <path d="M22 36 L68 28 M26 45 L72 37" stroke="#D97706" strokeWidth="2" strokeLinecap="round" />
        <circle cx="23" cy="43" r="5" fill="#16A34A" />
        <circle cx="27" cy="48" r="4" fill="#EF4444" />
        <circle cx="72" cy="34" r="5" fill="#FDE68A" />
      </svg>
    );
  }
  if (key.includes('rice') || key.includes('biryani')) {
    return (
      <svg viewBox="0 0 96 80" className="h-20 w-24" aria-hidden="true">
        <path d="M18 42 C18 62, 78 62, 78 42 Z" fill="#1E293B" />
        <ellipse cx="48" cy="40" rx="30" ry="13" fill="#FEF3C7" stroke="#F59E0B" strokeWidth="2" />
        <circle cx="38" cy="38" r="3.5" fill="#16A34A" />
        <circle cx="52" cy="36" r="3.5" fill="#EA580C" />
        <circle cx="60" cy="41" r="3" fill="#16A34A" />
        <circle cx="45" cy="43" r="3.5" fill="#F59E0B" />
      </svg>
    );
  }
  if (key.includes('samosa') || key.includes('puff') || key.includes('bhature')) {
    return (
      <svg viewBox="0 0 96 80" className="h-20 w-24" aria-hidden="true">
        <ellipse cx="48" cy="58" rx="34" ry="11" fill="#F8FAFC" stroke="#E2E8F0" strokeWidth="2" />
        <path d="M24 55 L42 24 L60 55 Z" fill="#F59E0B" stroke="#B45309" strokeWidth="2" strokeLinejoin="round" />
        <path d="M44 55 L60 28 L76 55 Z" fill="#FBBF24" stroke="#B45309" strokeWidth="2" strokeLinejoin="round" />
        <circle cx="32" cy="58" r="4.5" fill="#16A34A" />
      </svg>
    );
  }
  if (key.includes('coffee') || key.includes('tea')) {
    return (
      <svg viewBox="0 0 96 80" className="h-20 w-24" aria-hidden="true">
        <rect x="30" y="24" width="32" height="36" rx="8" fill={key.includes('cold') ? '#92400E' : '#F8FAFC'} stroke="#475569" strokeWidth="2" />
        <path d="M62 31 C72 31, 72 48, 62 48" fill="none" stroke="#475569" strokeWidth="3" strokeLinecap="round" />
        <ellipse cx="46" cy="25" rx="14" ry="4.5" fill="#78350F" />
        <path d="M39 14 Q41 9 39 5 M47 14 Q49 9 47 5 M54 14 Q56 9 54 5" stroke="#94A3B8" strokeWidth="2" fill="none" strokeLinecap="round" />
      </svg>
    );
  }
  if (category === 'Drinks' || key.includes('juice')) {
    return (
      <svg viewBox="0 0 96 80" className="h-20 w-24" aria-hidden="true">
        <path d="M32 22 L64 22 L59 62 L37 62 Z" fill="#FEF08A" stroke="#CA8A04" strokeWidth="2" strokeLinejoin="round" />
        <path d="M48 10 L56 32" stroke="#16A34A" strokeWidth="3" strokeLinecap="round" />
        <circle cx="62" cy="22" r="7" fill="#84CC16" stroke="#4D7C0F" strokeWidth="1.5" />
        <rect x="40" y="34" width="7" height="7" rx="1.5" fill="#FFFFFF" opacity="0.7" />
        <rect x="50" y="42" width="7" height="7" rx="1.5" fill="#FFFFFF" opacity="0.7" />
      </svg>
    );
  }
  // Default sandwich / snack platter
  return (
    <svg viewBox="0 0 96 80" className="h-20 w-24" aria-hidden="true">
      <path d="M18 52 L48 24 L78 52 Z" fill="#FDE68A" stroke="#D97706" strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M24 52 L72 52" stroke="#16A34A" strokeWidth="4" strokeLinecap="round" />
      <path d="M26 56 L70 56" stroke="#EF4444" strokeWidth="3" strokeLinecap="round" />
      <path d="M20 60 L76 60" stroke="#F59E0B" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

export function FoodArtwork({ name, category, className = '' }: DishProps) {
  const palette =
    category === 'Drinks'
      ? 'from-sky-50 via-cyan-50 to-emerald-50'
      : category === 'Meals'
        ? 'from-amber-50 via-orange-50 to-yellow-50'
        : category === 'Rolls'
          ? 'from-orange-50 via-rose-50 to-amber-50'
          : 'from-emerald-50 via-amber-50 to-orange-50';

  return (
    <div className={`grid place-items-center overflow-hidden rounded-2xl bg-gradient-to-br ${palette} ring-1 ring-black/5 ${className}`}>
      <DishSvg name={name} category={category} />
    </div>
  );
}

export function CanteenArtwork({ canteen }: { canteen: string }) {
  const isIt = canteen.toLowerCase().includes('it');
  const isMba = canteen.toLowerCase().includes('mba');
  return (
    <svg viewBox="0 0 220 90" className="h-full w-full opacity-35" aria-hidden="true">
      <circle cx="176" cy="24" r="36" fill="white" fillOpacity="0.24" />
      <circle cx="194" cy="64" r="24" fill="white" fillOpacity="0.16" />
      {isIt ? (
        <path d="M128 64 C144 34, 184 30, 198 64 Z" fill="white" fillOpacity="0.35" />
      ) : isMba ? (
        <rect x="144" y="28" width="44" height="44" rx="14" fill="white" fillOpacity="0.28" />
      ) : (
        <circle cx="162" cy="52" r="22" fill="white" fillOpacity="0.3" />
      )}
    </svg>
  );
}
