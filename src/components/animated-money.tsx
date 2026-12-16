import { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { brl } from '@/lib/format';
import { cn } from '@/lib/cn';

/**
 * Números animados + ocultar/exibir valores, compartilhado pelas telas
 * financeiras (Ganhos do motoboy, Carteira do lojista, Admin financeiro).
 * Pedido do dono (2026-12-15): contagem do zero até o valor, gráfico
 * animado e olhinho para esconder os valores.
 */

export const COUNT_UP_MS = 800;
export const HIDDEN_MONEY = 'R$ ••••';
export const HIDDEN_VALUE = '••••';

/** Easing suave: rápido no começo, desacelera até pousar no valor final. */
export function easeOutCubic(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return 1 - (1 - x) ** 3;
}

/** Valor intermediário da contagem entre `from` e `to` no progresso 0–1. */
export function countUpValue(from: number, to: number, progress: number): number {
  return from + (to - from) * easeOutCubic(progress);
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Conta do zero até `value` ao montar e anima de novo (do valor exibido
 * até o novo) quando `value` muda — trocar período/filtro reanima.
 * Quem pede menos movimento no aparelho vê o valor final direto.
 */
export function useCountUp(value: number, durationMs = COUNT_UP_MS): number {
  const [display, setDisplay] = useState(0);
  const fromRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const from = fromRef.current;
    if (from === value || prefersReducedMotion() || durationMs <= 0) {
      fromRef.current = value;
      setDisplay(value);
      return;
    }
    let start: number | null = null;
    const tick = (now: number) => {
      if (start === null) start = now;
      const progress = (now - start) / durationMs;
      const current = countUpValue(from, value, progress);
      fromRef.current = current;
      setDisplay(current);
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        fromRef.current = value;
        setDisplay(value);
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [value, durationMs]);

  return display;
}

/** Número animado genérico (contagens, entregas etc.). */
export function AnimatedNumber({
  value, format, className,
}: {
  value: number;
  format?: (n: number) => string;
  className?: string;
}) {
  const display = useCountUp(value);
  const text = format ? format(Math.round(display)) : Math.round(display).toLocaleString('pt-BR');
  return <span className={cn('tabular-nums', className)}>{text}</span>;
}

/**
 * Valor em R$ animado do zero até o final. Com `hidden`, mostra ••••
 * sem animar (nada do valor vaza durante a contagem).
 */
export function AnimatedMoney({
  cents, hidden = false, prefix = '', className,
}: {
  cents: number | null | undefined;
  hidden?: boolean;
  prefix?: string;
  className?: string;
}) {
  const display = useCountUp(hidden ? 0 : (cents ?? 0));
  if (hidden) return <span className={className}>{prefix}{HIDDEN_MONEY}</span>;
  return <span className={cn('tabular-nums', className)}>{prefix}{brl(Math.round(display))}</span>;
}

/**
 * Preferência de ocultar valores, lembrada no aparelho por tela
 * (chave própria de cada tela financeira).
 */
export function useHiddenValues(storageKey: string) {
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem(storageKey) === '1'; } catch { return false; }
  });
  const toggleHidden = () => setHidden((h) => {
    try { localStorage.setItem(storageKey, h ? '0' : '1'); } catch { /* sem storage */ }
    return !h;
  });
  return { hidden, toggleHidden };
}

/** Botão de olho (ocultar/exibir valores), toque mínimo de 44px. */
export function EyeToggle({
  hidden, onToggle, className,
}: {
  hidden: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={hidden ? 'Mostrar valores' : 'Ocultar valores'}
      aria-pressed={hidden}
      title={hidden ? 'Mostrar valores' : 'Ocultar valores'}
      className={cn(
        'grid h-11 min-h-[44px] w-11 min-w-[44px] shrink-0 place-items-center rounded-full transition active:scale-95',
        className,
      )}
    >
      {hidden ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
    </button>
  );
}
