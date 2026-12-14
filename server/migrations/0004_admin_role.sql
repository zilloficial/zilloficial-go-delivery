-- Papel da equipe administrativa. Migration separada: um valor novo de enum
-- não pode ser usado na mesma transação em que é criado.
alter type public.user_role add value if not exists 'admin';
