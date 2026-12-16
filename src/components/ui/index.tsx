import { forwardRef, useEffect, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { AnimatePresence, motion, useDragControls } from 'framer-motion';
import { Loader2, X } from 'lucide-react';
import { cn } from '@/lib/cn';

// ---------------- Button
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 font-semibold transition active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 select-none',
  {
    variants: {
      variant: {
        primary: 'bg-go-gradient text-white shadow-lift hover:brightness-105',
        solid: 'bg-brand-orange text-white hover:brightness-95',
        dark: 'bg-brand-black text-white hover:bg-black',
        outline: 'border border-black/10 bg-white text-brand-black hover:bg-brand-bg',
        // Secundário sobre painel escuro (antes cada tela remendava o
        // outline com border-white/.. bg-white/.. text-white).
        outlineDark: 'border border-white/25 bg-white/5 text-white hover:bg-white/10',
        ghost: 'text-brand-black hover:bg-black/5',
        // Perigo discreto (antes: variant ghost + text-red-600 remendado).
        dangerGhost: 'text-red-700 hover:bg-red-50',
        danger: 'bg-red-50 text-red-700 hover:bg-red-100',
        // Sucesso/online (antes: primary remendado com bg-emerald-500).
        success: 'bg-emerald-700 text-white hover:bg-emerald-800',
      },
      size: {
        // sm com área de toque decente (h-9 = 35px no celular era pouco).
        sm: 'h-11 rounded-xl px-4 text-sm',
        md: 'h-12 rounded-2xl px-5 text-base',
        // CTA grande rounded-3xl: era o que as telas já forçavam por cima
        // do rounded-2xl (Ativar, Aceitar, Chamar motoboy...).
        lg: 'h-14 rounded-3xl px-6 text-base',
        icon: 'h-11 w-11 rounded-2xl',
      },
      block: { true: 'w-full' },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  loading?: boolean;
}
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, block, loading, children, disabled, ...props }, ref) => (
  <button ref={ref} className={cn(buttonVariants({ variant, size, block }), className)} disabled={disabled || loading} {...props}>
    {loading && <Loader2 className="h-4 w-4 animate-spin" />}
    {children}
  </button>
));
Button.displayName = 'Button';

// ---------------- Inputs
interface FieldProps { label?: string; error?: string | null; hint?: string; children: ReactNode; className?: string }
export function Field({ label, error, hint, children, className }: FieldProps) {
  return (
    <div className={className}>
      {label && <label className="label">{label}</label>}
      {children}
      {error ? <p className="mt-1 text-xs font-medium text-red-600">{error}</p> : hint ? <p className="mt-1 text-xs text-brand-muted">{hint}</p> : null}
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => (
  <input ref={ref} className={cn('input', className)} {...p} />
));
Input.displayName = 'Input';

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => (
  <textarea ref={ref} className={cn('input h-auto min-h-[88px] py-3', className)} {...p} />
));
Textarea.displayName = 'Textarea';

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(({ className, children, ...p }, ref) => (
  <select ref={ref} className={cn('input appearance-none', className)} {...p}>{children}</select>
));
Select.displayName = 'Select';

// ---------------- Card / Badge / Spinner / Skeleton
export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('card p-5', className)}>{children}</div>;
}

const badgeTone: Record<string, string> = {
  orange: 'bg-brand-orangeSoft text-brand-orangeDeep', green: 'bg-emerald-50 text-emerald-700', gray: 'bg-black/5 text-brand-muted',
  red: 'bg-red-50 text-red-700', yellow: 'bg-amber-50 text-amber-700', dark: 'bg-brand-black text-white',
};
export function Badge({ tone = 'gray', children, className }: { tone?: keyof typeof badgeTone; children: ReactNode; className?: string }) {
  return <span className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold', badgeTone[tone], className)}>{children}</span>;
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn('h-6 w-6 animate-spin text-brand-orange', className)} />;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-shimmer rounded-2xl bg-[linear-gradient(90deg,#f1f1f1,#fafafa,#f1f1f1)] bg-[length:200%_100%]', className)} />;
}

export function Stat({ label, value, icon }: { label: string; value: ReactNode; icon?: ReactNode }) {
  return (
    <div className="rounded-2xl bg-brand-bg p-3.5">
      <div className="flex items-center gap-1.5 text-xs font-medium text-brand-muted">{icon}{label}</div>
      <div className="mt-1 font-display text-lg font-bold">{value}</div>
    </div>
  );
}

// ---------------- Bottom sheet
export function Sheet({ open, onClose, title, children, full }: { open: boolean; onClose: () => void; title?: string; children: ReactNode; full?: boolean }) {
  const dragControls = useDragControls();
  // Trava a rolagem da página atrás enquanto o modal está aberto: o gesto
  // rola só o conteúdo do modal (overscroll contido), sem arrastar o fundo
  // nem fazer a barra do navegador aparecer/sumir e redimensionar o modal.
  useEffect(() => {
    if (!open) return;
    const prevHtml = document.documentElement.style.overflow;
    const prevBody = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = prevHtml;
      document.body.style.overflow = prevBody;
    };
  }, [open ]);
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="fixed inset-0 z-40 touch-none overscroll-none bg-black/40" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose} />
          <motion.div
            role="dialog" aria-modal="true"
            // svh (não dvh): altura estável — dvh muda quando a barra do
            // navegador recolhe/aparece durante a rolagem e fazia o modal
            // (e o mapa dentro dele) encolher e crescer ao rolar.
            className={cn('fixed inset-x-0 bottom-0 z-50 mx-auto flex w-full max-w-xl flex-col rounded-t-4xl bg-white shadow-2xl md:max-w-3xl md:rounded-4xl md:bottom-4 lg:max-w-4xl', full ? 'h-[calc(100svh-env(safe-area-inset-top,0px)-0.75rem)] md:h-[92svh]' : 'max-h-[calc(100svh-env(safe-area-inset-top,0px)-0.75rem)] md:max-h-[90svh]')}
            initial={{ y: '100%' }} animate={{ y: 0 }} exit={{ y: '100%' }} transition={{ type: 'spring', damping: 30, stiffness: 300 }}
            // Arrastar para fechar só pela alça/cabeçalho: gesto no conteúdo
            // rola o modal (e no mapa, move o mapa), nunca arrasta a folha.
            drag="y" dragListener={false} dragControls={dragControls}
            dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: 0.4 }}
            onDragEnd={(_, i) => { if (i.offset.y > 140) onClose(); }}
          >
            <div className="shrink-0 touch-none" onPointerDown={(e) => dragControls.start(e)}>
              <div className="mx-auto mt-3 h-1.5 w-12 rounded-full bg-black/10" />
              <div className="flex items-center justify-between px-5 pb-2 pt-3">
                <h3 className="text-lg font-bold">{title}</h3>
                <button onClick={onClose} onPointerDown={(e) => e.stopPropagation()} className="-mr-2 grid h-11 w-11 shrink-0 place-items-center rounded-full hover:bg-black/5" aria-label="Fechar"><X className="h-5 w-5" /></button>
              </div>
            </div>
            <div className="min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain px-5 safe-bottom [--safe-bottom-pad:1.5rem] [-webkit-overflow-scrolling:touch] md:px-8">{children}</div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

// ---------------- Segmented / choice chips
export function Chips<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string; icon?: ReactNode }[] }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button type="button" key={o.value} onClick={() => onChange(o.value)} aria-pressed={value === o.value}
          className={cn('chip', value === o.value && 'chip-active')}>
          {o.icon}{o.label}
        </button>
      ))}
    </div>
  );
}

export function Steps({ total, current }: { total: number; current: number }) {
  return (
    <div className="flex gap-1.5">
      {Array.from({ length: total }).map((_, i) => (
        <div key={i} className={cn('h-1.5 flex-1 rounded-full transition-colors', i <= current ? 'bg-go-gradient' : 'bg-black/10')} />
      ))}
    </div>
  );
}

export function Alert({ tone = 'orange', children, icon }: { tone?: 'orange' | 'red' | 'green' | 'gray'; children: ReactNode; icon?: ReactNode }) {
  const t = { orange: 'bg-brand-orangeSoft text-orange-900', red: 'bg-red-50 text-red-700', green: 'bg-emerald-50 text-emerald-800', gray: 'bg-brand-bg text-brand-muted' }[tone];
  return <div className={cn('flex gap-2.5 rounded-2xl p-3.5 text-sm', t)}>{icon}<div className="flex-1">{children}</div></div>;
}
