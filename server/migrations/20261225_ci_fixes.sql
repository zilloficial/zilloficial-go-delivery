-- Correções do CI (2026-12-17): 0031 criou admin_broadcast com 6 parâmetros
-- (p_template com default), mas "create or replace" com assinatura diferente
-- NÃO substitui a antiga de 5 parâmetros (0030): as duas coexistiam e a
-- chamada com 3 argumentos do teste de banco ficava ambígua
-- ("function admin_broadcast(unknown, unknown, unknown) is not unique").
-- Remove a assinatura antiga; a nova cobre todos os chamadores (o servidor
-- chama com 6 argumentos e os defaults cobrem link/seleção/modelo).
drop function if exists public.admin_broadcast(text, text, text, text, uuid[]);
