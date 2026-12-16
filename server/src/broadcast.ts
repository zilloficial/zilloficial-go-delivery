/** Aviso do Admin (orientações) e status do Pix de repasse do motoboy. */

/** Modelo pronto do dono: orientar a ativar o Pix em Ganhos > Pix. */
export const PIX_ACTIVATION_TEMPLATE = {
  title: 'Ative seu Pix para repasse',
  body: 'Se ainda não ativou o seu Pix, vá na aba Ganhos > Pix e ative o seu Pix para receber os valores dos seus repasses.',
  link: '/entregador/ganhos?pix=1',
} as const;

/** Destino do aviso: só caminho interno do app, nunca URL externa. */
export function isInternalAppLink(link: string): boolean {
  return /^\/(entregador|lojista)(\/|\?|$)/.test(link) && !link.includes('..');
}

export type PixStatus = 'ativo' | 'pendente';

/** Pix ativo = chave cadastrada; sem chave = pendente (Admin vê o destaque). */
export function pixStatus(pixKey: string | null | undefined): PixStatus {
  return pixKey && pixKey.trim() ? 'ativo' : 'pendente';
}
