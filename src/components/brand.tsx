import type { ReactNode } from 'react';
import logoMark from '@/assets/logo-mark.webp';
import { cn } from '@/lib/cn';

/** Artes oficiais do mascote (public/mascote), uma por contexto. */
export type MascotArt =
  | 'original' | 'scooter' | 'acenando' | 'encomenda' | 'comemoracao'
  | 'rastreamento' | 'atendimento' | 'coracao' | 'chuva' | 'cupom'
  | 'natal' | 'pizza' | 'mercado' | 'bracos-cruzados' | 'estrela' | 'corrida'
  | 'entregador-perfil';

const MASCOT_SRC: Record<MascotArt, string> = {
  original: '/mascote/go_01_original.webp',
  scooter: '/mascote/go_02_scooter.webp',
  acenando: '/mascote/go_03_acenando.webp',
  encomenda: '/mascote/go_04_encomenda.webp',
  comemoracao: '/mascote/go_05_comemoracao.webp',
  rastreamento: '/mascote/go_06_rastreamento.webp',
  atendimento: '/mascote/go_07_atendimento.webp',
  coracao: '/mascote/go_08_coracao.webp',
  chuva: '/mascote/go_09_chuva.webp',
  cupom: '/mascote/go_10_cupom.webp',
  natal: '/mascote/go_11_natal.webp',
  pizza: '/mascote/go_12_pizza.webp',
  mercado: '/mascote/go_13_mercado.webp',
  'bracos-cruzados': '/mascote/go_14_bracos_cruzados.webp',
  estrela: '/mascote/go_15_estrela.webp',
  corrida: '/mascote/go_16_corrida.webp',
  'entregador-perfil': '/mascote/go_entregador_perfil.webp',
};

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

/** Mascote oficial (recorte do arquivo enviado, sem alterações no personagem).
 * Fixo, de pé sobre um chão (base/sombra sob os pés) — sem flutuar. */
const MASCOT_ALT: Record<MascotArt, string> = {
  original: 'Mascote GO Delivery', scooter: 'Mascote GO Delivery na scooter laranja',
  acenando: 'Mascote GO Delivery acenando', encomenda: 'Mascote GO Delivery com encomenda',
  comemoracao: 'Mascote GO Delivery comemorando', rastreamento: 'Mascote GO Delivery com rastreamento no mapa',
  atendimento: 'Mascote GO Delivery no atendimento', coracao: 'Mascote GO Delivery com coração',
  chuva: 'Mascote GO Delivery na chuva', cupom: 'Mascote GO Delivery com cupom',
  natal: 'Mascote GO Delivery de Natal', pizza: 'Mascote GO Delivery com pizza',
  mercado: 'Mascote GO Delivery com compras de mercado', 'bracos-cruzados': 'Mascote GO Delivery de braços cruzados',
  estrela: 'Mascote GO Delivery com estrela', corrida: 'Mascote GO Delivery correndo para entregar',
  'entregador-perfil': 'Mascote entregador GO Delivery na scooter',
};

export function Mascot({ className, ground = true, art = 'original', eager = false }: { className?: string; ground?: boolean; art?: MascotArt; eager?: boolean }) {
  // Classes de layout (margens, mx-auto, shrink) vão para o contêiner do chão;
  // o restante (altura etc.) fica na imagem.
  const parts = (className ?? '').split(/\s+/).filter(Boolean);
  const layout = parts.filter((c) => /^(mx-auto|m[trblxy]?-|shrink-0)$/.test(c));
  const imgClass = parts.filter((c) => !layout.includes(c) && c !== 'relative');
  return (
    <span className={cn('relative block w-fit leading-none', layout)}>
      {ground && (
        <>
          <span aria-hidden className="absolute bottom-[0.5%] left-1/2 h-[8%] w-[80%] -translate-x-1/2 rounded-[50%] bg-[radial-gradient(ellipse_at_center,rgba(255,138,0,0.30),rgba(255,96,0,0.10)_55%,transparent_75%)] ring-1 ring-brand-orange/25" />
          <span aria-hidden className="absolute bottom-[1.5%] left-1/2 h-[5%] w-[52%] -translate-x-1/2 rounded-[50%] bg-black/50 blur-[6px]" />
        </>
      )}
      <img
        src={MASCOT_SRC[art]} alt={MASCOT_ALT[art]} draggable={false} width={720} height={900}
        loading={eager ? 'eager' : 'lazy'} fetchPriority={eager ? 'high' : 'auto'}
        className={cn('relative block w-auto max-w-full select-none object-contain', imgClass)}
      />
    </span>
  );
}

export function EmptyState({ title, text, action, mascot: withMascot = true, art = 'encomenda' }: { title: string; text?: string; action?: ReactNode; mascot?: boolean; art?: MascotArt }) {
  return (
    <div className="flex min-h-[40dvh] flex-col items-center justify-center px-6 py-10 text-center md:min-h-[46dvh]">
      {withMascot && <Mascot art={art} className="mb-4 h-36 md:h-44" />}
      <h3 className="text-lg font-bold">{title}</h3>
      {text && <p className="mt-1 max-w-xs text-sm text-brand-muted md:max-w-md">{text}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
