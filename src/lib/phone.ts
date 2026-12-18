import { maskPhone, onlyDigits } from './format';

/**
 * Telefone brasileiro seguro para montar Ligar/WhatsApp.
 * Aceita DDD + número (10/11 dígitos) ou já com DDI 55 (12/13 dígitos).
 * Qualquer outra coisa retorna null: a tela mostra o número como veio,
 * sem botão morto nem link quebrado.
 */
export function phoneLinks(raw: string | null | undefined, whatsappText = '') {
  if (!raw) return null;
  let d = onlyDigits(raw);
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  if (d.length !== 10 && d.length !== 11) return null;
  if (d[0] === '0') return null; // DDD não começa com 0
  const intl = `55${d}`;
  return {
    display: maskPhone(d),
    tel: `tel:+${intl}`,
    whatsapp: `https://wa.me/${intl}${whatsappText ? `?text=${encodeURIComponent(whatsappText)}` : ''}`,
  };
}
