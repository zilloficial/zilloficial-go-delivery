/**
 * Política de senha para senhas NOVAS (cadastro, redefinição, troca).
 * Senhas existentes continuam valendo no login — ninguém é trancado fora;
 * a política só vale quando a senha é criada/trocada.
 * Mínimo 10, letras + números, sem as senhas mais vazadas nem sequências
 * óbvias. O hash em si é bcrypt (auth.ts), nunca texto puro.
 */
const COMMON = new Set([
  '1234567890', '123456789', '12345678', '1234567', '123456', '12345',
  'senha123', 'senha1234', 'password', 'password1', 'qwerty123', 'qwertyuiop',
  'abc123456', 'abcd1234', '1111111111', '0000000000', '1020304050',
  'mudar123', 'admin123', 'godelivery', 'delivery123', 'brasil123',
  'futebol123', 'amor12345', 'deus12345', 'jesus123', 'familia123',
]);

export function passwordIssue(password: string, email?: string): string | null {
  if (password.length < 10) return 'Use pelo menos 10 caracteres na senha.';
  if (password.length > 200) return 'Senha longa demais.';
  if (!/[A-Za-zÀ-ÿ]/.test(password) || !/\d/.test(password)) {
    return 'Use letras e números na senha.';
  }
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || /^(senha|password|qwerty|admin|mudar|godelivery)/.test(lower)) {
    return 'Essa senha é muito comum. Escolha outra.';
  }
  if (/^(.)\1+$/.test(password)) return 'Senha repetida demais. Escolha outra.';
  if (/(012345|123456|234567|345678|456789|987654|876543|abcdef|qwerty)/.test(lower)) {
    return 'Evite sequências óbvias (123456, abcdef) na senha.';
  }
  const local = email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 4 && lower.includes(local)) {
    return 'Não use seu e-mail dentro da senha.';
  }
  return null;
}
