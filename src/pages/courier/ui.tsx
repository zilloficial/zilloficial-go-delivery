import type { ReactNode } from 'react';
import { CheckCircle2, Circle, MapPin, Store } from 'lucide-react';
import { cn } from '@/lib/cn';

/** Cabeçalho preto das telas do motoboy (referência laranja/preto/branco). */
export function CourierHero({ title, subtitle, right, children, wide }: { title: string; subtitle?: string; right?: ReactNode; children?: ReactNode; wide?: boolean }) {
  return (
    <header className={`mx-auto w-full max-w-xl px-5 safe-top [--safe-top-pad:1.25rem] md:max-w-3xl md:px-8 lg:max-w-5xl ${wide ? 'md:max-w-7xl lg:max-w-7xl' : ''}`}>
      <div className="relative overflow-hidden rounded-4xl bg-brand-black p-5 text-white md:p-7">
        <div aria-hidden className="absolute -right-10 -top-14 h-40 w-40 rounded-full bg-brand-orange/30 blur-2xl" />
        <div className="relative flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-extrabold">{title}</h1>
            {subtitle && <p className="mt-0.5 text-sm text-white/60">{subtitle}</p>}
          </div>
          {right}
        </div>
        {children && <div className="relative mt-4">{children}</div>}
      </div>
    </header>
  );
}

/** Linha do checklist "Antes de começar" — estado real (ok/pendente). */
export function CheckRow({ icon, label, detail, ok }: { icon: ReactNode; label: string; detail: string; ok: boolean }) {
  return (
    <li className="flex items-center gap-3 py-2.5">
      <span className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-2xl', ok ? 'bg-brand-orangeSoft text-brand-orange' : 'bg-black/5 text-brand-muted')}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">{label}</span>
        <span className="block truncate text-xs text-brand-muted">{detail}</span>
      </span>
      {ok
        ? <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700" aria-label="Pronto" />
        : <Circle className="h-5 w-5 shrink-0 text-black/20" aria-label="Pendente" />}
    </li>
  );
}

/** Item da referência ainda sem dado/backend: estado honesto, sem valor inventado. */
export function SoonRow({ icon, label }: { icon: ReactNode; label: string }) {
  return (
    <li className="flex items-center gap-3 py-2.5 opacity-60">
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-black/5 text-brand-muted">{icon}</span>
      <span className="flex-1 text-sm font-semibold">{label}</span>
      <span className="rounded-full bg-black/5 px-2.5 py-1 text-caption font-semibold text-brand-muted">Em breve</span>
    </li>
  );
}

/** Rota coleta → entrega (endereços reais da oferta/entrega). */
export function RouteTimeline({ pickupTitle, pickupDetail, dropTitle, dropDetail }: {
  pickupTitle: string; pickupDetail?: string; dropTitle: string; dropDetail?: string;
}) {
  return (
    <div className="relative space-y-4 pl-1">
      <span aria-hidden className="absolute bottom-4 left-[15px] top-4 w-0.5 rounded bg-gradient-to-b from-brand-orange to-brand-black/70" />
      <div className="relative flex gap-3">
        <span className="z-10 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-orange text-white"><Store className="h-4 w-4" /></span>
        <div className="min-w-0">
          <p className="text-caption font-bold uppercase tracking-wide text-brand-orange">Coleta</p>
          <p className="truncate font-semibold">{pickupTitle}</p>
          {pickupDetail && <p className="text-sm text-brand-muted">{pickupDetail}</p>}
        </div>
      </div>
      <div className="relative flex gap-3">
        <span className="z-10 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-black text-white"><MapPin className="h-4 w-4" /></span>
        <div className="min-w-0">
          <p className="text-caption font-bold uppercase tracking-wide text-brand-muted">Entrega</p>
          <p className="truncate font-semibold">{dropTitle}</p>
          {dropDetail && <p className="text-sm text-brand-muted">{dropDetail}</p>}
        </div>
      </div>
    </div>
  );
}

export function fmtDuration(s: number) {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h${String(m).padStart(2, '0')}` : `${m} min`;
}
