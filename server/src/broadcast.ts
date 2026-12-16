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

export type BroadcastAudience = 'couriers' | 'merchants' | 'all';

export interface BroadcastTemplate {
  id: string;
  label: string;
  audience: BroadcastAudience;
  title: string;
  body: string;
  link: string | null;
}

/**
 * Biblioteca de modelos de aviso do Admin. Cada modelo tem público travado:
 * modelo de motoboy nunca vai para lojista e vice-versa; só o aviso geral
 * vai para todos. Título/mensagem são editáveis antes de enviar; o destino
 * (tela que abre ao tocar) é o do modelo.
 */
export const BROADCAST_TEMPLATES: BroadcastTemplate[] = [
  // ---- Motoboy (só motoboy aprovado) ----
  { id: 'motoboy-pix-repasse', label: 'Ativar Pix para repasse', audience: 'couriers',
    title: PIX_ACTIVATION_TEMPLATE.title, body: PIX_ACTIVATION_TEMPLATE.body, link: PIX_ACTIVATION_TEMPLATE.link },
  { id: 'motoboy-gps', label: 'Ativar localização (GPS)', audience: 'couriers',
    title: 'Ative sua localização',
    body: 'Para receber chamados perto de você, ative a localização (GPS) do celular e permita o acesso do GO. Sem localização, você não aparece para as lojas.',
    link: '/entregador' },
  { id: 'motoboy-notificacoes', label: 'Ativar notificações e toque', audience: 'couriers',
    title: 'Ative as notificações de chamada',
    body: 'Ative as notificações do GO e deixe o volume do celular alto: é assim que o toque de chamada avisa quando chega corrida para você.',
    link: '/entregador/perfil' },
  { id: 'motoboy-mensalidade', label: 'Mensalidade vencendo/vencida', audience: 'couriers',
    title: 'Sua mensalidade precisa de atenção',
    body: 'Confira sua mensalidade do GO: com ela em dia você continua recebendo chamados. Se estiver vencida, regularize e volte a receber na hora.',
    link: '/entregador/assinatura' },
  { id: 'motoboy-documentos', label: 'Documentos/CNH pendentes', audience: 'couriers',
    title: 'Complete seus documentos',
    body: 'Falta documento no seu cadastro (como a CNH). Envie pelo app para ficar apto a receber chamados.',
    link: '/entregador/cadastro' },
  { id: 'motoboy-boas-vindas', label: 'Boas-vindas / primeiros passos', audience: 'couriers',
    title: 'Bem-vindo ao GO Delivery',
    body: 'Primeiros passos: ative a localização e as notificações, cadastre seu Pix em Ganhos > Pix e fique online para receber chamados.',
    link: '/entregador' },
  { id: 'motoboy-repasse', label: 'Repasse realizado', audience: 'couriers',
    title: 'Repasse realizado',
    body: 'Seu repasse da semana foi enviado para o seu Pix. Confira os valores em Ganhos.',
    link: '/entregador/ganhos' },
  // ---- Lojista (só lojista) ----
  { id: 'lojista-notificacoes', label: 'Ativar notificações', audience: 'merchants',
    title: 'Ative as notificações da loja',
    body: 'Ative as notificações do GO neste aparelho/computador para acompanhar seus chamados e entregas sem precisar ficar atualizando a tela.',
    link: '/lojista/perfil' },
  { id: 'lojista-localizacao', label: 'Confirmar localização da loja', audience: 'merchants',
    title: 'Confira a localização da sua loja',
    body: 'Confira se o endereço e o ponto da loja no mapa estão certos: é assim que o motoboy encontra você fácil na coleta.',
    link: '/lojista/perfil' },
  { id: 'lojista-saldo', label: 'Saldo acabando / recarregar', audience: 'merchants',
    title: 'Seu saldo de créditos está acabando',
    body: 'Recarregue seus créditos para continuar chamando motoboy sem interrupção. O saldo que sobra continua na sua carteira.',
    link: '/lojista/financeiro' },
  { id: 'lojista-boas-vindas', label: 'Boas-vindas / primeiros passos', audience: 'merchants',
    title: 'Bem-vindo ao GO Delivery',
    body: 'Primeiros passos: confirme a localização da loja, ative as notificações e recarregue créditos para chamar seu primeiro motoboy.',
    link: '/lojista' },
  // ---- Todos (único que vai para motoboy e lojista) ----
  { id: 'geral-manutencao', label: 'Manutenção / aviso geral', audience: 'all',
    title: 'Aviso do GO Delivery',
    body: 'Teremos uma manutenção programada e o app pode ficar instável por alguns minutos. Obrigado pela compreensão.',
    link: null },
];

export function broadcastTemplate(id: string | null | undefined): BroadcastTemplate | null {
  if (!id) return null;
  return BROADCAST_TEMPLATES.find((t) => t.id === id) ?? null;
}

/**
 * Trava de público do modelo: retorna o erro ou null se pode enviar.
 * Modelo de motoboy só para 'couriers', de lojista só para 'merchants',
 * geral só para 'all'; destino precisa ser o do modelo.
 */
export function templateAudienceError(
  templateId: string | null | undefined, audience: BroadcastAudience, link: string | null | undefined,
): string | null {
  if (!templateId) return null;
  const t = broadcastTemplate(templateId);
  if (!t) return 'Modelo de aviso desconhecido.';
  if (t.audience !== audience) {
    return t.audience === 'couriers'
      ? 'Este modelo é só para motoboy e não pode ser enviado para lojista.'
      : t.audience === 'merchants'
        ? 'Este modelo é só para lojista e não pode ser enviado para motoboy.'
        : 'Este modelo é o aviso geral, para todos.';
  }
  if ((link ?? null) !== t.link) return 'O destino deste modelo não pode ser trocado.';
  return null;
}
