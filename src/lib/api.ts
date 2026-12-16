/**
 * Cliente da API própria do GO Delivery.
 *
 * - Base em VITE_API_URL (ex.: https://godelivery-api.shardweb.app).
 * - Tokens em localStorage; refresh automático (uma tentativa) em respostas 401.
 * - Erros no formato { error: <código>, message } viram ApiError com `.code`
 *   (códigos iguais aos de src/lib/errors.ts).
 * - Realtime via SSE em GET /events com Bearer (fetch + stream, pois
 *   EventSource não envia cabeçalho Authorization). Uma única conexão é
 *   compartilhada por todos os assinantes, com reconexão e backoff.
 */

const rawUrl = (import.meta.env.VITE_API_URL as string | undefined)?.trim();

export const apiUrl = rawUrl ? rawUrl.replace(/\/+$/, '') : '';

export const missingConfig: string[] = [!apiUrl && 'VITE_API_URL'].filter(Boolean) as string[];
export const isConfigured = missingConfig.length === 0;

export class ApiError extends Error {
  constructor(public code: string, message: string, public status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

// ---------------------------------------------------------------- tokens

const ACCESS_KEY = 'go-delivery.access_token';
const REFRESH_KEY = 'go-delivery.refresh_token';

export interface TokenPair { access_token: string; refresh_token: string }

type AuthListener = (hasSession: boolean) => void;
const authListeners = new Set<AuthListener>();

function storageGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function storageSet(key: string, value: string | null) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* armazenamento indisponível (modo privado etc.) */ }
}

const device = storageGet('go-device') || globalThis.crypto?.randomUUID?.() || '';
if (device) storageSet('go-device', device);
export const deviceHeaders: Record<string,string> = device ? { 'X-GO-Device': device } : {};
export const getAccessToken = () => storageGet(ACCESS_KEY);
export const getRefreshToken = () => storageGet(REFRESH_KEY);
export const hasSession = () => !!getAccessToken() || !!getRefreshToken();

export function setTokens(tokens: Partial<TokenPair>) {
  if (tokens.access_token) storageSet(ACCESS_KEY, tokens.access_token);
  if (tokens.refresh_token) storageSet(REFRESH_KEY, tokens.refresh_token);
  authListeners.forEach((l) => l(hasSession()));
}

export function clearTokens() {
  storageSet(ACCESS_KEY, null);
  storageSet(REFRESH_KEY, null);
  authListeners.forEach((l) => l(false));
}

/** Avisa quando a sessão some (logout ou refresh recusado) ou é criada. */
export function onAuthChange(listener: AuthListener): () => void {
  authListeners.add(listener);
  return () => { authListeners.delete(listener); };
}

// ---------------------------------------------------------------- refresh

let refreshPromise: Promise<boolean> | null = null;

/** Troca o refresh token por um novo par. Chamadas simultâneas compartilham a mesma requisição. */
export function refreshTokens(): Promise<boolean> {
  if (refreshPromise) return refreshPromise;
  const refresh_token = getRefreshToken();
  if (!refresh_token || !apiUrl) return Promise.resolve(false);
  refreshPromise = (async () => {
    try {
      const res = await fetch(`${apiUrl}/auth/refresh`, {
        method: 'POST',
        headers: { ...deviceHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token }),
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) {
        // Sessão persistente: só uma recusa definitiva do servidor
        // (401/403 — refresh revogado, conta bloqueada, senha trocada)
        // desloga. Rede fora, 502 de deploy ou 5xx NÃO apagam os tokens:
        // a próxima tentativa renova e o usuário nem percebe.
        if (res.status === 401 || res.status === 403) clearTokens();
        return false;
      }
      const data = (await res.json()) as Partial<TokenPair>;
      if (!data.access_token) return false; // resposta estranha: mantém a sessão
      setTokens({ access_token: data.access_token, refresh_token: data.refresh_token ?? refresh_token });
      return true;
    } catch {
      return false; // sem rede: mantém os tokens, tenta de novo depois
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

// ---------------------------------------------------------------- requisições

export interface RequestOptions {
  method?: string;
  body?: unknown;
  /** false = rota pública, sem Authorization e sem refresh em 401. */
  auth?: boolean;
  /** Corpo multipart já montado (uploads); `body` é ignorado. */
  formData?: FormData;
  /** Headers extras (ex.: Idempotency-Key). */
  headers?: Record<string, string>;
}

function authHeader(): Record<string, string> {
  const token = getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function rawFetch(path: string, opts: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = { ...deviceHeaders };
  if (!opts.formData) headers['Content-Type'] = 'application/json';
  if (opts.auth !== false) Object.assign(headers, authHeader());
  if (opts.headers) Object.assign(headers, opts.headers);
  try {
    return await fetch(`${apiUrl}${path}`, {
      method: opts.method ?? (opts.body !== undefined || opts.formData ? 'POST' : 'GET'),
      headers,
      body: opts.formData ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      // Sem isto, uma consulta lenta (ex.: GitHub em Código e abertura)
      // ficava pendurada até o proxy derrubar e o navegador mostrar o
      // erro cru "Failed to fetch" na tela.
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    throw new ApiError('network_error', 'Não foi possível falar com o servidor agora. Confira a conexão e tente de novo.', 0);
  }
}

async function toApiError(res: Response): Promise<ApiError> {
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  return new ApiError(data.error ?? 'internal_error', data.message ?? data.error ?? 'Erro inesperado.', res.status);
}

/** Chama a API própria e devolve o JSON; lança ApiError em erro HTTP. */
export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  if (!apiUrl) throw new ApiError('integration_not_configured', 'VITE_API_URL não configurada.', 0);
  let res = await rawFetch(path, opts);
  if (res.status === 401 && opts.auth !== false && getRefreshToken()) {
    if (await refreshTokens()) res = await rawFetch(path, opts);
  }
  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json().catch(() => ({}))) as T;
}

export const apiGet = <T>(path: string, opts: RequestOptions = {}) => api<T>(path, { ...opts, method: 'GET' });
export const apiPost = <T>(path: string, body?: unknown, opts: RequestOptions = {}) =>
  api<T>(path, { ...opts, method: 'POST', body: body ?? {} });
export const apiPatch = <T>(path: string, body: unknown) => api<T>(path, { method: 'PATCH', body });
export const apiPut = <T>(path: string, body: unknown) => api<T>(path, { method: 'PUT', body });
export const apiDelete = <T>(path: string, body?: unknown) => api<T>(path, { method: 'DELETE', body });

/** URL de leitura de arquivo: GET /files/:bucket/<path> (logo é público; privados exigem Bearer). */
export function fileUrl(bucket: string, path: string): string {
  if (/^https?:\/\//i.test(path) || path.startsWith('blob:') || path.startsWith('data:')) return path;
  const clean = path.replace(/^\/+/, '');
  const encoded = clean.split('/').map(encodeURIComponent).join('/');
  return `${apiUrl}/files/${encodeURIComponent(bucket)}/${encoded}`;
}

/** Baixa um arquivo privado com Bearer e devolve uma blob URL (revogar ao descartar). */
export async function fetchPrivateFileUrl(bucket: string, path: string): Promise<string> {
  const url = fileUrl(bucket, path);
  const get = async () => {
    try { return await fetch(url, { headers: { ...deviceHeaders, ...authHeader() }, signal: AbortSignal.timeout(25_000) }); }
    catch { throw new ApiError('network_error', 'Não foi possível falar com o servidor agora. Confira a conexão e tente de novo.', 0); }
  };
  let res = await get();
  if (res.status === 401 && getRefreshToken() && (await refreshTokens())) res = await get();
  if (!res.ok) throw await toApiError(res);
  return URL.createObjectURL(await res.blob());
}

// ---------------------------------------------------------------- realtime (SSE)

export interface ServerEvent {
  type: string;
  data: Record<string, unknown>;
}

type EventListener = (event: ServerEvent) => void;
type StatusListener = (connected: boolean) => void;

const eventListeners = new Set<EventListener>();
const statusListeners = new Set<StatusListener>();
let sseAbort: AbortController | null = null;

/**
 * Estado reportado a quem mostra o indicador de conexão. Uma queda
 * transitória (proxy reciclando a conexão, evento perdido, troca de rede)
 * NÃO vira "sem conexão" na hora: entra em 'connecting' por uma carência
 * enquanto a reconexão automática roda, e só marca 'disconnected' se não
 * reconectar dentro dela. Sem isso o topo da home do motoboy ficava
 * vermelho mesmo online e com a API respondendo pelo polling.
 */
type SseState = 'connecting' | 'connected' | 'disconnected';
const SSE_GRACE_MS = 8_000;
const SSE_CONNECT_TIMEOUT_MS = 10_000;
/** Servidor manda heartbeat a cada 25 s; silêncio maior que isto é conexão morta. */
const SSE_STALE_MS = 60_000;
let sseState: SseState = 'connecting';
let sseGraceTimer: ReturnType<typeof setTimeout> | null = null;
let sseReported = true;

function reportSseStatus() {
  const value = sseState !== 'disconnected';
  if (sseReported === value) return;
  sseReported = value;
  statusListeners.forEach((l) => l(value));
}

function markSseConnected() {
  if (sseGraceTimer) { clearTimeout(sseGraceTimer); sseGraceTimer = null; }
  sseState = 'connected';
  reportSseStatus();
}

function markSseDropped() {
  if (sseState === 'disconnected') return;
  sseState = 'connecting';
  if (!sseGraceTimer) {
    sseGraceTimer = setTimeout(() => {
      sseGraceTimer = null;
      if (sseState !== 'connected') {
        sseState = 'disconnected';
        reportSseStatus();
      }
    }, SSE_GRACE_MS);
  }
  reportSseStatus();
}

function resetSseState() {
  if (sseGraceTimer) { clearTimeout(sseGraceTimer); sseGraceTimer = null; }
  sseState = 'connecting';
  sseReported = true;
}

function dispatchSseFrame(frame: string) {
  let type = 'message';
  const dataLines: string[] = [];
  for (const line of frame.split('\n')) {
    if (line.startsWith('event:')) type = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
  }
  if (!dataLines.length) return; // heartbeat/comentário
  let data: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(dataLines.join('\n')) as unknown;
    if (parsed && typeof parsed === 'object') data = parsed as Record<string, unknown>;
    else data = { value: parsed };
  } catch {
    data = { raw: dataLines.join('\n') };
  }
  // alguns servidores mandam o tipo dentro do payload
  if (type === 'message' && typeof data.type === 'string') type = data.type;
  eventListeners.forEach((l) => {
    try { l({ type, data }); } catch { /* ouvinte com erro não derruba os demais */ }
  });
}

/** Acorda a espera do backoff (rede voltou, aba voltou, nova assinatura). */
let sseWake: (() => void) | null = null;
function wakeSse() {
  const wake = sseWake;
  sseWake = null;
  wake?.();
}

function sseSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      if (sseWake === done) sseWake = null;
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    sseWake = done;
  });
}

let sseWakeListenersReady = false;
function watchSseWakeups() {
  if (sseWakeListenersReady || typeof window === 'undefined') return;
  sseWakeListenersReady = true;
  window.addEventListener('online', wakeSse);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') wakeSse();
  });
}

async function sseLoop(signal: AbortSignal) {
  let backoffMs = 1000;
  while (!signal.aborted && eventListeners.size > 0) {
    let connectedAt = 0;
    try {
      if (!apiUrl || !hasSession()) throw new Error('sem sessão');
      const connect = () => {
        // Sem timeout, um connect pendurado (rede que voltou no meio)
        // travava o loop para sempre e o indicador nunca recuperava.
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), SSE_CONNECT_TIMEOUT_MS);
        const onAbort = () => timeout.abort();
        signal.addEventListener('abort', onAbort, { once: true });
        return fetch(`${apiUrl}/events`, {
          headers: { ...deviceHeaders, ...authHeader(), Accept: 'text/event-stream' },
          signal: timeout.signal,
        }).finally(() => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
        });
      };
      let res = await connect();
      if (res.status === 401 && (await refreshTokens())) res = await connect();
      if (!res.ok || !res.body) throw new Error(`SSE ${res.status}`);
      markSseConnected();
      connectedAt = Date.now();
      const reader = res.body.getReader();
      // Abortar precisa interromper a leitura, não só o connect.
      const cancelReader = () => { void reader.cancel().catch(() => undefined); };
      signal.addEventListener('abort', cancelReader, { once: true });
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        // Watchdog: proxy pode segurar uma conexão morta sem fechar o
        // stream; sem heartbeat dentro do prazo, derruba e reconecta.
        let staleTimer: ReturnType<typeof setTimeout> | undefined;
        const { done, value } = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            staleTimer = setTimeout(() => { cancelReader(); reject(new Error('SSE sem heartbeat')); }, SSE_STALE_MS);
          }),
        ]).finally(() => clearTimeout(staleTimer));
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let idx = buffer.indexOf('\n\n');
        while (idx >= 0) {
          dispatchSseFrame(buffer.slice(0, idx));
          buffer = buffer.slice(idx + 2);
          idx = buffer.indexOf('\n\n');
        }
      }
    } catch {
      if (signal.aborted) return;
    }
    if (signal.aborted || eventListeners.size === 0) return;
    markSseDropped();
    // Conexão que viveu bem zera o backoff; conexão que cai na hora
    // (proxy recusando stream) espaça as tentativas em vez de martelar.
    if (connectedAt && Date.now() - connectedAt > 10_000) backoffMs = 1000;
    const jitter = backoffMs * (0.75 + Math.random() * 0.5);
    await sseSleep(jitter, signal);
    backoffMs = Math.min(backoffMs * 2, 15_000);
  }
}

function ensureSse() {
  watchSseWakeups();
  if (sseAbort) { wakeSse(); return; }
  const controller = new AbortController();
  sseAbort = controller;
  void sseLoop(controller.signal).finally(() => {
    // Só o loop dono limpa o estado: um loop antigo terminando depois de
    // uma nova assinatura não pode derrubar o status nem órfão o loop
    // novo (era assim que o indicador travava em "sem conexão").
    if (sseAbort !== controller) return;
    sseAbort = null;
    if (eventListeners.size > 0) ensureSse();
    else resetSseState();
  });
}

/**
 * Assina os eventos do servidor (notification.created, delivery.updated,
 * offer.created/updated, wallet.updated, payment.updated,
 * delivery.location.updated). Retorna a função para cancelar a assinatura.
 * Onde a tela já tinha polling de segurança (ofertas), ele foi mantido como
 * fallback caso o SSE caia.
 */
export function subscribeEvents(listener: EventListener, onStatus?: StatusListener): () => void {
  eventListeners.add(listener);
  if (onStatus) {
    statusListeners.add(onStatus);
    onStatus(sseState !== 'disconnected');
  }
  ensureSse();
  return () => {
    eventListeners.delete(listener);
    if (onStatus) statusListeners.delete(onStatus);
    // Só aborta: quem limpa/reinicia é o finally do próprio loop, para
    // uma reassinatura imediata não ficar sem loop nem com status velho.
    if (eventListeners.size === 0) sseAbort?.abort();
  };
}

/** Aceita lista crua ou embrulhada ({ deliveries: [...] }, { items: [...] } etc.). */
export function unwrapList<T>(data: unknown, ...keys: string[]): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === 'object') {
    for (const key of [...keys, 'items', 'results', 'data']) {
      const value = (data as Record<string, unknown>)[key];
      if (Array.isArray(value)) return value as T[];
    }
  }
  return [];
}
