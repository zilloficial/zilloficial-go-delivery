/**
 * Ativações obrigatórias (regra do dono, 2026-12-15):
 *  - lojista: notificações push ativadas neste aparelho (celular ou
 *    computador) para poder chamar motoboy;
 *  - motoboy: GPS/localização ativado para ficar online e receber chamadas;
 *  - lojista: localização da loja confirmada no mapa (pino salvo) para
 *    chamar motoboy — é esse ponto que o motoboy usa para encontrar a loja.
 *
 * Obrigatório não é travar tudo: login, recarga/cobrança e entrega em
 * andamento nunca são bloqueados. A trava entra no uso normal (chamar /
 * ficar online). Permissão negada no navegador o app não contorna: mostra
 * o passo a passo e só pede de novo no toque da pessoa.
 */

export type PushGate = 'ok' | 'activate' | 'denied' | 'unsupported' | 'unavailable';
export type GpsGate = 'ok' | 'activate' | 'denied' | 'unsupported';

export interface MerchantPushState {
  /** Servidor tem push configurado (VAPID). Sem isso a culpa não é do lojista. */
  serverPush: boolean;
  permission: NotificationPermission | 'unsupported';
  /** Permissão concedida E inscrição ativa neste aparelho. */
  isOn: boolean;
  /** Desligado pelo próprio lojista no Perfil. */
  turnedOff: boolean;
}

export function merchantPushGate(s: MerchantPushState): PushGate {
  if (!s.serverPush) return 'unavailable'; // não bloqueia por falha nossa
  if (s.isOn && !s.turnedOff) return 'ok';
  if (s.permission === 'unsupported') return 'unsupported';
  if (s.permission === 'denied') return 'denied';
  return 'activate'; // nunca pediu, ou desligou no Perfil: botão ativa
}

/** Só chama motoboy com push ativo (ou push indisponível no servidor). */
export const merchantPushBlocksCall = (gate: PushGate) => gate !== 'ok' && gate !== 'unavailable';

export interface StoreLocationLike { lat: number; lng: number }

/**
 * Pino da loja válido: coordenadas reais dentro do Brasil. Endereço salvo
 * sem pino (0,0 ou fora do país) não serve para o motoboy encontrar a loja.
 */
export function storeLocationOk(address: StoreLocationLike | null | undefined): boolean {
  if (!address) return false;
  const { lat, lng } = address;
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= -34 && lat <= 6 && lng >= -74 && lng <= -34
    && !(lat === 0 && lng === 0);
}

export interface CourierGpsState {
  permission: PermissionState | 'unsupported' | 'unknown';
  hasPosition: boolean;
  /** Entrega em andamento: nunca derruba o motoboy no meio. */
  inDelivery: boolean;
}

export function courierGpsGate(s: CourierGpsState): GpsGate {
  if (s.inDelivery) return 'ok';
  if (s.permission === 'unsupported') return 'unsupported';
  if (s.permission === 'denied') return 'denied';
  if (s.permission === 'granted' && s.hasPosition) return 'ok';
  return 'activate';
}

/** Passo a passo honesto quando o navegador já negou (o app não contorna). */
export const PUSH_DENIED_STEPS = [
  'Toque no cadeado/ícone ao lado do endereço do site, no navegador.',
  'Em "Notificações", escolha Permitir para o GO Delivery.',
  'Volte aqui e toque em "Já liberei — tentar de novo".',
  'No celular: Configurações › Notificações › GO Delivery › permitir.',
];

export const PUSH_UNSUPPORTED_STEPS = [
  'Neste navegador as notificações do GO ainda não funcionam.',
  'No iPhone: abra o GO no Safari, toque em Compartilhar › "Adicionar à Tela de Início" e abra pelo ícone novo.',
  'No computador: abra o GO no Chrome ou Edge atualizado e ative por aqui.',
];

export const GPS_DENIED_STEPS = [
  'Toque no cadeado/ícone ao lado do endereço do site, no navegador.',
  'Em "Localização", escolha Permitir para o GO Delivery.',
  'Confira se o GPS do celular está ligado (Configurações › Localização).',
  'Volte aqui e toque em "Já liberei — ativar GPS".',
];
