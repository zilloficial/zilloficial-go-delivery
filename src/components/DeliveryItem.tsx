import { Link } from 'react-router-dom';
import { ChevronRight, Package } from 'lucide-react';
import { Badge } from './ui';
import { brl, dateTime, STATUS_LABEL } from '@/lib/format';

const tone = (s: string) =>
  s === 'delivered' || s === 'returned' ? 'green' : s === 'cancelled' || s === 'payment_failed' ? 'red' : s === 'no_courier' ? 'yellow' : 'orange';

export function DeliveryItem({ to, code, status, title, subtitle, amount, at }: { to: string; code: string; status: string; title: string; subtitle: string; amount: number; at: string }) {
  return (
    <Link to={to} className="flex h-full items-center gap-3 rounded-2xl p-3 transition hover:bg-brand-bg md:rounded-3xl md:bg-white md:p-4 md:shadow-soft md:ring-1 md:ring-black/5 md:hover:shadow-lift">
      <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange"><Package className="h-5 w-5" /></div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="truncate font-semibold">{title}</p>
          <span className="text-caption text-brand-muted">{code}</span>
        </div>
        <p className="truncate text-xs text-brand-muted">{subtitle} · {dateTime(at)}</p>
        <Badge tone={tone(status)} className="mt-1">{STATUS_LABEL[status] ?? status}</Badge>
      </div>
      <div className="text-right">
        <p className="font-display font-bold">{brl(amount)}</p>
        <ChevronRight className="ml-auto h-4 w-4 text-brand-muted" />
      </div>
    </Link>
  );
}
