/** Canal de suporte com chat ao vivo: regras puras (horário, textos). */

export interface SupportHours {
  enabled: boolean;
  /** Dias da semana em America/Cuiaba: 0=domingo … 6=sábado. */
  days: number[];
  start: string; // 'HH:MM'
  end: string; // 'HH:MM' (pode ser menor que start = vira a noite)
}

export const DEFAULT_SUPPORT_HOURS: SupportHours = {
  enabled: true, days: [1, 2, 3, 4, 5, 6], start: '08:00', end: '18:00',
};

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function parseSupportHours(value: unknown): SupportHours {
  const v = (value ?? {}) as Partial<SupportHours>;
  const days = Array.isArray(v.days)
    ? [...new Set(v.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))]
    : DEFAULT_SUPPORT_HOURS.days;
  return {
    enabled: v.enabled !== false,
    days: days.length ? days : DEFAULT_SUPPORT_HOURS.days,
    start: typeof v.start === 'string' && TIME_RE.test(v.start) ? v.start : DEFAULT_SUPPORT_HOURS.start,
    end: typeof v.end === 'string' && TIME_RE.test(v.end) ? v.end : DEFAULT_SUPPORT_HOURS.end,
  };
}

const DAY_NAMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];

/** "segunda a sábado, das 08:00 às 18:00" — texto honesto para o usuário. */
export function supportHoursLabel(h: SupportHours): string {
  if (!h.enabled) return 'sem horário fixo';
  const days = [...h.days].sort((a, b) => a - b);
  const contiguous = days.length > 2 && days.every((d, i) => i === 0 || d === days[i - 1] + 1);
  const label = contiguous
    ? `${DAY_NAMES[days[0]]} a ${DAY_NAMES[days[days.length - 1]]}`
    : days.map((d) => DAY_NAMES[d]).join(', ');
  return `${label}, das ${h.start} às ${h.end}`;
}

/** Está dentro do horário de suporte agora (America/Cuiaba)? */
export function isWithinSupportHours(h: SupportHours, now = new Date()): boolean {
  if (!h.enabled) return false;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Cuiaba', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  const [sh, sm] = h.start.split(':').map(Number);
  const [eh, em] = h.end.split(':').map(Number);
  const start = sh * 60 + sm;
  const end = eh * 60 + em;
  if (start === end) return h.days.includes(weekday); // 24h nos dias marcados
  if (start < end) return h.days.includes(weekday) && minutes >= start && minutes < end;
  // Vira a noite (ex.: 18:00–02:00): depois da meia-noite vale o dia anterior.
  if (minutes >= start) return h.days.includes(weekday);
  if (minutes < end) return h.days.includes((weekday + 6) % 7);
  return false;
}

export type SupportStatus = 'waiting' | 'active' | 'closed';

export const SUPPORT_STATUS_LABEL: Record<SupportStatus, string> = {
  waiting: 'Aguardando atendimento',
  active: 'Em atendimento',
  closed: 'Encerrada',
};

/** Aviso ao abrir conversa: nunca promete atendimento imediato que não existe. */
export function supportWelcomeMessage(h: SupportHours, now = new Date()): string {
  if (isWithinSupportHours(h, now)) {
    return 'Você está na fila do suporte GOLEVA. O plantonista responde por aqui assim que assumir sua conversa.';
  }
  return `Agora estamos fora do horário de suporte (${supportHoursLabel(h)}). Sua mensagem ficou na fila e responderemos assim que possível.`;
}
