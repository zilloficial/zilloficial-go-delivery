import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight } from 'lucide-react';
import { apiGet, isConfigured } from '@/lib/api';
import { publicUrl } from '@/lib/storage';
import { cn } from '@/lib/cn';

export interface BannerData { id: string; title: string; subtitle: string | null; image_path: string | null; cta_label: string | null; link_url: string | null }

export function BannerCard({ b, preview = false, className }: { b: BannerData; preview?: boolean; className?: string }) {
  const img = publicUrl('banners', b.image_path);
  const inner = (
    <div className={cn('relative flex min-h-[132px] overflow-hidden rounded-3xl bg-go-gradient p-5 text-white', className)}>
      {img && <img src={img} alt="" className="absolute inset-0 h-full w-full object-cover" />}
      {img && <div className="absolute inset-0 bg-gradient-to-r from-black/70 via-black/30 to-transparent" />}
      <div className="relative flex max-w-[80%] flex-col justify-center">
        <p className="font-display text-lg font-extrabold leading-tight">{b.title || 'Título do banner'}</p>
        {b.subtitle && <p className="mt-1 text-sm text-white/90">{b.subtitle}</p>}
        {b.cta_label && <span className="mt-3 inline-flex w-fit items-center gap-1 rounded-xl bg-white px-3 py-1.5 text-sm font-bold text-brand-black">{b.cta_label}<ArrowRight className="h-4 w-4" /></span>}
      </div>
    </div>
  );
  if (preview || !b.link_url) return inner;
  return b.link_url.startsWith('/') ? <Link to={b.link_url}>{inner}</Link> : <a href={b.link_url} target="_blank" rel="noopener noreferrer">{inner}</a>;
}

/** Carrossel com os banners ativos para o público do usuário (filtrado pelo banco/RLS). */
export function BannerCarousel({ className }: { className?: string }) {
  const [items, setItems] = useState<BannerData[]>([]);
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!isConfigured) return;
    apiGet<{ banners: BannerData[] }>('/banners').then((r) => setItems(r.banners ?? [])).catch(() => setItems([]));
  }, []);
  useEffect(() => {
    if (items.length < 2) return;
    const t = setInterval(() => setI((x) => (x + 1) % items.length), 6000);
    return () => clearInterval(t);
  }, [items.length]);
  if (!items.length) return null;
  return (
    <div className={cn('relative', className)}>
      <AnimatePresence mode="wait">
        <motion.div key={items[i].id} initial={{ opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24 }} transition={{ duration: 0.3 }}>
          <BannerCard b={items[i]} />
        </motion.div>
      </AnimatePresence>
      {items.length > 1 && (
        <div className="mt-2 flex justify-center gap-1.5">
          {items.map((b, k) => <button key={b.id} aria-label={`Banner ${k + 1}`} onClick={() => setI(k)} className={cn('h-1.5 rounded-full transition-all', k === i ? 'w-5 bg-brand-orange' : 'w-1.5 bg-black/15')} />)}
        </div>
      )}
    </div>
  );
}
