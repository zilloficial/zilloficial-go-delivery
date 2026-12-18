/** Metadados de SEO por rota (SPA): título, descrição, canonical e robots.
 * Rotas públicas são indexáveis; login, áreas privadas e admin são noindex. */

export const SITE_URL = 'https://www.goleva.com.br';

interface RouteMeta {
  title: string;
  description: string;
  index: boolean;
}

const PUBLIC: Record<string, RouteMeta> = {
  '/': {
    title: 'GOLEVA — Você vende. A gente entrega.',
    description:
      'Chame um motoboy para o seu negócio, veja o preço pela rota real e acompanhe a entrega ao vivo. Lojista sem mensalidade: pague só pelo que usar.',
    index: true,
  },
  '/cadastro/lojista': {
    title: 'Cadastro de lojista — GOLEVA',
    description:
      'Cadastre sua loja na GOLEVA e chame motoboys sob demanda, com preço pela rota real e acompanhamento ao vivo no mapa.',
    index: true,
  },
  '/cadastro/entregador': {
    title: 'Seja entregador — GOLEVA',
    description:
      'Fique online quando quiser, veja valor e destino antes de aceitar e receba o ganho no saldo ao finalizar cada entrega.',
    index: true,
  },
  '/termos': {
    title: 'Termos de uso — GOLEVA',
    description: 'Termos de uso da plataforma GOLEVA para lojistas e entregadores.',
    index: true,
  },
  '/excluir-conta': {
    title: 'Excluir minha conta — GOLEVA',
    description: 'Como excluir sua conta GOLEVA e seus dados pessoais, pelo app ou por solicitação sem login.',
    index: true,
  },
  '/privacidade': {
    title: 'Privacidade — GOLEVA',
    description: 'Como a GOLEVA trata os dados de lojistas, entregadores e clientes.',
    index: true,
  },
};

function setMeta(selector: string, attr: string, value: string) {
  let el = document.head.querySelector<HTMLMetaElement>(selector);
  if (!el) {
    el = document.createElement('meta');
    const [key, val] = selector.replace('meta[', '').replace(']', '').split('=');
    el.setAttribute(key, val.replace(/"/g, ''));
    document.head.appendChild(el);
  }
  el.setAttribute(attr, value);
}

/** Aplica os metadados da rota atual. Preserva o prefixo "(n)" de atualização. */
export function applyRouteMeta(pathname: string) {
  const meta = PUBLIC[pathname];
  const title = meta?.title ?? 'GOLEVA — Você vende. A gente entrega.';
  const prefix = document.title.match(/^\(\d+\)\s*/)?.[0] ?? '';
  document.title = prefix + title;
  setMeta('meta[name="description"]', 'content', meta?.description ?? PUBLIC['/'].description);
  setMeta('meta[name="robots"]', 'content', meta?.index ? 'index, follow' : 'noindex, nofollow');
  setMeta('meta[property="og:title"]', 'content', title);
  setMeta('meta[property="og:description"]', 'content', meta?.description ?? PUBLIC['/'].description);
  setMeta('meta[property="og:url"]', 'content', SITE_URL + pathname);
  let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canonical) {
    canonical = document.createElement('link');
    canonical.rel = 'canonical';
    document.head.appendChild(canonical);
  }
  canonical.href = SITE_URL + pathname;
}
