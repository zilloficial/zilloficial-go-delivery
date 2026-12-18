/**
 * Destino do "voltar" de Termos/Privacidade.
 *
 * O app da loja é só login/cadastro: quem veio de dentro do app
 * (boas-vindas, login, cadastro, home/perfil) ou abriu a página direto
 * volta para as boas-vindas, nunca para a landing. Só quem chegou pelo
 * rodapé da landing volta para a landing.
 */
export function legalBackTarget(from: unknown): '/' | '/boas-vindas' {
  return from === '/' ? '/' : '/boas-vindas';
}

/** Lê a origem gravada no state da navegação (Link state={{ from }}). */
export function legalBackFromState(state: unknown): '/' | '/boas-vindas' {
  const from = (state as { from?: unknown } | null | undefined)?.from;
  return legalBackTarget(from);
}
