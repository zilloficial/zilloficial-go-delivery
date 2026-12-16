export const onlyDigits = (s: string) => (s ?? '').replace(/\D/g, '');

export function brl(cents: number | null | undefined): string {
  return ((cents ?? 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function km(meters: number | null | undefined): string {
  const m = meters ?? 0;
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} km`;
}

export function minutes(seconds: number | null | undefined): string {
  const min = Math.max(1, Math.round((seconds ?? 0) / 60));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${min % 60} min`;
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function time(iso: string | null | undefined): string {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

// ---------- máscaras
export function maskCPF(v: string) {
  return onlyDigits(v).slice(0, 11).replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
}
export function maskCNPJ(v: string) {
  return onlyDigits(v).slice(0, 14).replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2');
}
export function maskPhone(v: string) {
  const d = onlyDigits(v).slice(0, 11);
  if (d.length <= 10) return d.replace(/^(\d{2})(\d)/, '($1) $2').replace(/(\d{4})(\d)/, '$1-$2');
  return d.replace(/^(\d{2})(\d)/, '($1) $2').replace(/(\d{5})(\d)/, '$1-$2');
}
export function maskCEP(v: string) {
  return onlyDigits(v).slice(0, 8).replace(/^(\d{5})(\d)/, '$1-$2');
}
export function maskPlate(v: string) {
  return v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
}

// ---------- validações
export function isValidCPF(v: string): boolean {
  const c = onlyDigits(v);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  const calc = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(c[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return calc(9) === Number(c[9]) && calc(10) === Number(c[10]);
}

export function isValidCNPJ(v: string): boolean {
  const c = onlyDigits(v);
  if (c.length !== 14 || /^(\d)\1{13}$/.test(c)) return false;
  const calc = (len: number) => {
    const w = len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = w.reduce((acc, wi, i) => acc + Number(c[i]) * wi, 0);
    const r = sum % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(c[12]) && calc(13) === Number(c[13]);
}

export const isValidPhone = (v: string) => /^\d{10,11}$/.test(onlyDigits(v));
export const isValidEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());
export const isValidPlate = (v: string) => /^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(maskPlate(v));
export function passwordIssues(p: string): string | null {
  if (p.length < 10) return 'Mínimo de 10 caracteres';
  if (!/[A-Za-zÀ-ÿ]/.test(p) || !/\d/.test(p)) return 'Use letras e números';
  if (/(012345|123456|234567|345678|456789|987654|876543|abcdef|qwerty)/i.test(p)) {
    return 'Evite sequências óbvias (123456, abcdef)';
  }
  return null;
}

export function ageFrom(dateIso: string): number {
  const b = new Date(dateIso + 'T12:00:00');
  const n = new Date();
  let a = n.getFullYear() - b.getFullYear();
  if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) a--;
  return a;
}

export const CATEGORY_LABEL: Record<string, string> = {
  food: 'Alimentação', documents: 'Documentos', medicine: 'Medicamentos', small_parcel: 'Pequenos volumes', other: 'Outros',
};
export const SIZE_LABEL: Record<string, string> = { small: 'Pequeno', medium: 'Médio', large: 'Grande' };
export const STATUS_LABEL: Record<string, string> = {
  awaiting_payment: 'Aguardando pagamento', payment_failed: 'Pagamento não aprovado', searching: 'Procurando entregador',
  no_courier: 'Sem entregador', courier_assigned: 'A caminho da coleta', arrived_pickup: 'No estabelecimento',
  picked_up: 'A caminho do destino', arrived_dropoff: 'Chegou ao destino', delivered: 'Concluída',
  returning: 'Retornando', returned: 'Devolvida', cancelled: 'Cancelada',
};
export const ACTIVE_STATUSES = ['awaiting_payment', 'searching', 'no_courier', 'courier_assigned', 'arrived_pickup', 'picked_up', 'arrived_dropoff', 'returning'];
