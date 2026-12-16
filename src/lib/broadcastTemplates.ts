/** Modelos de aviso do Admin: público travado por modelo. */
export type BroadcastAudience = 'couriers' | 'merchants' | 'all';

export interface BroadcastTemplate {
  id: string;
  label: string;
  audience: BroadcastAudience;
  title: string;
  body: string;
  link: string | null;
}

export const AUDIENCE_LABEL: Record<BroadcastAudience, string> = {
  couriers: 'Só motoboy',
  merchants: 'Só lojista',
  all: 'Todos',
};

/** Modelo só pode ir para o público dele (Pix/repasse nunca para lojista). */
export function templateFitsAudience(t: BroadcastTemplate, audience: BroadcastAudience): boolean {
  return t.audience === audience;
}

export function groupTemplates(templates: BroadcastTemplate[]): Record<BroadcastAudience, BroadcastTemplate[]> {
  return {
    couriers: templates.filter((t) => t.audience === 'couriers'),
    merchants: templates.filter((t) => t.audience === 'merchants'),
    all: templates.filter((t) => t.audience === 'all'),
  };
}
