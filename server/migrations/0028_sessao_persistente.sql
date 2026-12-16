-- =====================================================================
-- GO Delivery — Sessão persistente: só desloga quem toca em Sair.
--
-- O refresh token passa de 30 para 365 dias com rotação deslizante
-- (server/src/auth.ts). Esta migration estende as sessões já abertas
-- (não revogadas e ainda válidas) para o novo prazo, para quem já está
-- logado não cair fora no prazo antigo nem precisar entrar de novo.
-- Revogados e já expirados ficam como estão.
-- =====================================================================
set search_path = public;

update public.refresh_tokens
   set expires_at = greatest(expires_at, now() + interval '365 days')
 where revoked_at is null
   and expires_at > now();
