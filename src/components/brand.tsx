import { motion } from 'framer-motion';
import type { ReactNode } from 'react';
import logoMark from '@/assets/logo-mark.webp';
import mascot from '@/assets/mascot.webp';
import { cn } from '@/lib/cn';

/** Logo oficial (símbolo enviado pela marca, sem alterações) + nome. */
export function Logo({ size = 32, withName = true, dark = false, className }: { size?: number; withName?: boolean; dark?: boolean; className?: string }) {
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <img src={logoMark} alt="GO Delivery" style={{ height: size }} className="w-auto" draggable={false} />
      {withName && (
        <span className={cn('font-display font-extrabold tracking-tight', dark ? 'text-white' : 'text-brand-black')} style={{ fontSize: size * 0.62 }}>
          GO <span className="text-gradient">Delivery</span>
        </span>
      )}
    </div>
  );
}

/** Mascote oficial (recorte do arquivo enviado, sem alterações no personagem). */
export function Mascot({ className, float = false }: { className?: string; float?: boolean }) {
  return (
    <motion.img
      src={mascot} alt="Mascote GO Delivery" draggable={false}
      className={cn('select-none object-contain drop-shadow-[0_24px_40px_rgba(255,96,0,0.25)]', className)}
      animate={float ? { y: [0, -10, 0] } : undefined}
      transition={float ? { duration: 3.2, repeat: Infinity, ease: 'easeInOut' } : undefined}
    />
  );
}

export function EmptyState({ title, text, action, mascot: withMascot = true }: { title: string; text?: string; action?: ReactNode; mascot?: boolean }) {
  return (
    <div className="flex min-h-[40dvh] flex-col items-center justify-center px-6 py-10 text-center md:min-h-[46dvh]">
      {withMascot && <Mascot className="mb-4 h-36 md:h-44" />}
      <h3 className="text-lg font-bold">{title}</h3>
      {text && <p className="mt-1 max-w-xs text-sm text-brand-muted md:max-w-md">{text}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
