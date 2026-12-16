import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BadgeCheck, Check, Copy, CreditCard, ExternalLink, Loader2, QrCode, RefreshCw, TriangleAlert,
} from 'lucide-react';
import { Alert, Button, Chips } from '@/components/ui';
import { apiPost } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { brl, dateTime } from '@/lib/format';
import {
  isConfirmedStatus, METHOD_LABEL, parseReturnParams, paymentWaitPhase, stripReturnParams,
  PAYMENT_POLL_INTERVAL_MS, PAYMENT_STATUS_LABEL,
  type CheckoutReturnParams, type ConfirmReturnResult, type PayMethod, type PaymentCharge,
  type PaymentWaitPhase,
} from '@/lib/monetization';
import { cn } from '@/lib/cn';

/** Escolha Pix / cartão de crédito (fluxo legado; no InfinitePay quem oferece é o checkout). */
export function PayMethodPicker({ value, onChange }: { value: PayMethod; onChange: (v: PayMethod) => void }) {
  return (
    <Chips value={value} onChange={onChange} options={[
      { value: 'pix', label: 'Pix', icon: <QrCode className="h-4 w-4" /> },
      { value: 'credit_card', label: 'Cartão de crédito', icon: <CreditCard className="h-4 w-4" /> },
    ]} />
  );
}

/** Texto honesto do checkout InfinitePay: Pix e cartão na mesma página. */
export function InfinitePayNote({ className }: { className?: string }) {
  return (
    <p className={cn('text-sm text-brand-muted', className)}>
      Pagamento pela <b className="text-brand-black">InfinitePay</b>: na página de pagamento você
      escolhe <b className="text-brand-black">Pix (sem taxa)</b> ou cartão de crédito. Assim que
      pagar, esta tela confirma sozinha — sem precisar atualizar.
    </p>
  );
}

/* ------------------------------------------------------- polling da espera */

export interface PaymentPolling {
  phase: PaymentWaitPhase;
  checking: boolean;
  /** Último erro de consulta (a espera continua tentando). */
  pollError: string | null;
  /** Verifica agora; se ainda pendente, retoma o polling por mais uma janela. */
  checkNow: () => void;
}

/**
 * Consulta o status a cada ~4 s até confirmar/expirar/falhar ou estourar a
 * janela de ~10 min. Também verifica ao voltar para a aba/app (retorno do
 * checkout em outra aba ou do app do banco). Erro de consulta não encerra a
 * espera: tenta de novo no próximo ciclo.
 */
export function usePaymentPolling<T extends { status: string; expires_at?: string | null }>(args: {
  /** Id da cobrança; null desliga o polling. Trocar o id reinicia a janela. */
  pollKey: string | null;
  /** Status já conhecido (ex.: o da criação); confirmado não consulta. */
  initialStatus?: string | null;
  expiresAt?: string | null;
  fetchStatus: () => Promise<T>;
  onStatus: (s: T) => void;
}): PaymentPolling {
  const { pollKey } = args;
  const [phase, setPhase] = useState<PaymentWaitPhase>('waiting');
  const [checking, setChecking] = useState(false);
  const [pollError, setPollError] = useState<string | null>(null);
  const startedAt = useRef(0);
  const phaseRef = useRef<PaymentWaitPhase>('waiting');
  const fetchRef = useRef(args.fetchStatus);
  fetchRef.current = args.fetchStatus;
  const onStatusRef = useRef(args.onStatus);
  onStatusRef.current = args.onStatus;
  const expiresRef = useRef(args.expiresAt);
  expiresRef.current = args.expiresAt;

  const setPhaseBoth = (p: PaymentWaitPhase) => { phaseRef.current = p; setPhase(p); };

  const check = useCallback(async (restartWindow: boolean) => {
    if (!pollKey) return;
    if (restartWindow) { startedAt.current = Date.now(); setPhaseBoth('waiting'); }
    setChecking(true);
    try {
      const s = await fetchRef.current();
      setPollError(null);
      onStatusRef.current(s);
      setPhaseBoth(paymentWaitPhase({
        status: s.status, expiresAt: s.expires_at ?? expiresRef.current,
        startedAt: startedAt.current, now: Date.now(),
      }));
    } catch (e) {
      setPollError(errorMessage(e));
      // Sem resposta não dá para afirmar nada: segue esperando até o timeout.
      setPhaseBoth(paymentWaitPhase({
        status: null, expiresAt: expiresRef.current,
        startedAt: startedAt.current, now: Date.now(),
      }));
    }
    setChecking(false);
  }, [pollKey]);

  useEffect(() => {
    if (!pollKey) return;
    startedAt.current = Date.now();
    setPollError(null);
    if (isConfirmedStatus(args.initialStatus)) { setPhaseBoth('confirmed'); return; }
    setPhaseBoth(paymentWaitPhase({
      status: args.initialStatus, expiresAt: args.expiresAt,
      startedAt: startedAt.current, now: Date.now(),
    }));
    const tick = () => { if (phaseRef.current === 'waiting') void check(false); };
    const t = setInterval(tick, PAYMENT_POLL_INTERVAL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') tick(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible); };
    // initialStatus/expiresAt só valem na troca da cobrança.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollKey, check]);

  const checkNow = useCallback(() => { void check(true); }, [check]);
  return { phase, checking, pollError, checkNow };
}

/* ------------------------------------------------- retorno do checkout */

export interface CheckoutReturn {
  params: CheckoutReturnParams | null;
  /** null enquanto verifica; depois o {status, kind} do servidor. */
  result: ConfirmReturnResult | null;
  error: string | null;
  /** Reenvia os params ao servidor (botão "verificar de novo"). */
  recheck: () => Promise<ConfirmReturnResult | null>;
}

/**
 * Ao carregar com params de retorno da InfinitePay na URL, repassa uma vez
 * para POST /payments/infinitepay/confirm-return (quem verifica e credita é
 * o servidor — retorno do navegador nunca credita sozinho) e limpa os
 * params da URL para um F5 não repetir a chamada.
 */
export function useCheckoutReturn(onResult?: (r: ConfirmReturnResult, p: CheckoutReturnParams) => void): CheckoutReturn {
  const [params] = useState<CheckoutReturnParams | null>(() =>
    typeof window === 'undefined' ? null : parseReturnParams(window.location.search));
  const [result, setResult] = useState<ConfirmReturnResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sentRef = useRef(false);
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;

  const send = useCallback(async (): Promise<ConfirmReturnResult | null> => {
    if (!params) return null;
    try {
      const r = await apiPost<ConfirmReturnResult>('/payments/infinitepay/confirm-return', {
        order_nsu: params.order_nsu,
        transaction_nsu: params.transaction_nsu,
        slug: params.slug,
      });
      setResult(r); setError(null);
      onResultRef.current?.(r, params);
      return r;
    } catch (e) {
      setError(errorMessage(e));
      return null;
    }
  }, [params]);

  useEffect(() => {
    if (!params || sentRef.current) return;
    sentRef.current = true;
    const clean = stripReturnParams(window.location.search);
    window.history.replaceState(null, '', `${window.location.pathname}${clean}${window.location.hash}`);
    void send();
  }, [params, send]);

  return { params, result, error, recheck: send };
}

/* ----------------------------------------------------- tela de espera */

export interface CheckoutWaitingProps {
  phase: PaymentWaitPhase;
  /** Valor cobrado (total pago). */
  totalCents?: number | null;
  checkoutUrl?: string | null;
  expiresAt?: string | null;
  captureMethod?: string | null;
  receiptUrl?: string | null;
  /** Linha extra ao confirmar (ex.: novo saldo / assinatura liberada). */
  confirmedDetail?: string | null;
  checking?: boolean;
  pollError?: string | null;
  onCheckAgain?: () => void;
  /** Cancela a cobrança aguardando (sem esperar o link expirar). */
  onCancel?: () => Promise<void> | void;
  cancelling?: boolean;
}

/**
 * Espera do checkout InfinitePay: botão abre o pagamento em nova aba (a tela
 * de espera fica aberta aqui, inclusive no PWA) e o status atualiza sozinho
 * via polling até mostrar "Pago ✅".
 */
export function CheckoutWaiting({
  phase, totalCents, checkoutUrl, expiresAt, captureMethod, receiptUrl,
  confirmedDetail, checking, pollError, onCheckAgain, onCancel, cancelling,
}: CheckoutWaitingProps) {
  const [copied, setCopied] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const copyLink = async () => {
    if (!checkoutUrl) return;
    try {
      await navigator.clipboard.writeText(checkoutUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch { /* link continua visível para copiar manualmente */ }
  };

  if (phase === 'confirmed') {
    return (
      <div role="status" className="rounded-3xl border border-emerald-500/30 bg-emerald-50/70 p-5 text-center">
        <BadgeCheck className="mx-auto h-10 w-10 text-emerald-700" />
        <p className="mt-2 font-display text-2xl font-extrabold text-emerald-800">
          Pago ✅{totalCents != null && <span> · {brl(totalCents)}</span>}
        </p>
        <p className="mt-1 text-sm text-emerald-900/80">
          Pagamento confirmado{captureMethod ? ` via ${METHOD_LABEL[captureMethod] ?? captureMethod}` : ''}.
          {confirmedDetail ? ` ${confirmedDetail}` : ''}
        </p>
        {receiptUrl && (
          <a href={receiptUrl} target="_blank" rel="noopener noreferrer"
            className="mt-2 inline-block text-sm font-bold text-brand-orange">
            Ver comprovante
          </a>
        )}
      </div>
    );
  }

  const stopped = phase !== 'waiting';
  return (
    <div role="status" aria-live="polite"
      className={cn('rounded-3xl border p-5',
        stopped ? 'border-amber-500/30 bg-amber-50/70' : 'border-brand-orange/25 bg-brand-orangeSoft/60')}>
      <div className="flex items-start gap-3">
        {stopped
          ? <TriangleAlert className="mt-0.5 h-6 w-6 shrink-0 text-amber-700" />
          : <Loader2 className="mt-0.5 h-6 w-6 shrink-0 animate-spin text-brand-orange" />}
        <div className="min-w-0 flex-1">
          <p className="font-display text-lg font-extrabold">
            {phase === 'waiting' && <>Aguardando pagamento{totalCents != null && <span className="text-brand-orange"> · {brl(totalCents)}</span>}</>}
            {phase === 'expired' && 'Link de pagamento vencido'}
            {phase === 'failed' && 'Pagamento não concluído'}
            {phase === 'timeout' && 'Ainda não confirmamos o pagamento'}
          </p>
          <p className="mt-0.5 text-sm text-brand-muted">
            {phase === 'waiting' && (
              <>Pague na página da InfinitePay (Pix sem taxa ou cartão) e volte para cá:
                esta tela atualiza sozinha assim que o pagamento cair.
                {expiresAt && <> Link válido até {dateTime(expiresAt)}.</>}</>
            )}
            {phase === 'expired' && (
              <>Este link venceu sem confirmação. Se você já pagou, toque em “Verificar de novo” —
                pagamento feito pode cair a qualquer momento e o saldo é creditado automaticamente.
                Se não pagou, gere um novo pagamento.</>
            )}
            {phase === 'failed' && (
              <>A cobrança foi cancelada ou não foi aprovada. Nenhum valor foi creditado —
                você pode gerar um novo pagamento quando quiser.</>
            )}
            {phase === 'timeout' && (
              <>Ficamos consultando por alguns minutos e o pagamento ainda não apareceu.
                Se você já pagou, ele pode levar um pouco mais — toque em “Verificar de novo”.
                Se não pagou, use o botão abaixo para abrir o pagamento.</>
            )}
          </p>
          {pollError && phase === 'waiting' && (
            <p className="mt-1 text-xs text-brand-muted">
              Não consegui consultar o status agora ({pollError}) — continuo tentando automaticamente.
            </p>
          )}
        </div>
      </div>

      {checkoutUrl && phase !== 'failed' && (
        <>
          <a href={checkoutUrl} target="_blank" rel="noopener noreferrer" className="mt-4 block">
            <Button block size="lg">
              <ExternalLink className="h-5 w-5" /> Pagar com Pix ou cartão
            </Button>
          </a>
          <p className="mt-2 break-all text-center text-xs text-brand-muted">
            Abre em nova aba, sem perder esta tela. Link direto:{' '}
            <a href={checkoutUrl} target="_blank" rel="noopener noreferrer"
              className="font-semibold text-brand-orange underline">{checkoutUrl}</a>
          </p>
          <Button block variant="outline" className="mt-3" onClick={copyLink}>
            {copied ? <><Check className="h-5 w-5" /> Link copiado</> : <><Copy className="h-5 w-5" /> Copiar link de pagamento</>}
          </Button>
        </>
      )}
      {onCheckAgain && (
        <Button block variant={checkoutUrl && phase !== 'failed' ? 'ghost' : 'primary'} size="lg"
          className="mt-2" loading={checking} onClick={onCheckAgain}>
          <RefreshCw className="h-5 w-5" /> Verificar de novo
        </Button>
      )}
      {onCancel && (phase === 'waiting' || phase === 'timeout') && (
        confirmingCancel ? (
          <div className="mt-3 rounded-2xl bg-white/70 p-4">
            <p className="text-sm font-bold">Cancelar esta cobrança?</p>
            <p className="mt-1 text-sm text-brand-muted">
              Ela sai da espera e você pode gerar outra na hora. Se você já pagou
              pelo link, não se preocupe: o pagamento cai e é creditado normalmente —
              cancelar aqui não apaga pagamento feito.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <Button variant="outline" size="lg" disabled={cancelling}
                onClick={() => setConfirmingCancel(false)}>
                Voltar
              </Button>
              <Button variant="danger" size="lg" loading={cancelling}
                onClick={() => void onCancel()}>
                Sim, cancelar
              </Button>
            </div>
          </div>
        ) : (
          <Button block variant="dangerGhost" size="lg" className="mt-1"
            onClick={() => setConfirmingCancel(true)}>
            Cancelar cobrança
          </Button>
        )
      )}
    </div>
  );
}

/* ------------------------------------------------------- fluxo legado */

function qrSrc(qr: string): string | null {
  if (/^(data:|https?:\/\/)/i.test(qr)) return qr;
  // base64 puro de imagem (PNG/JPEG) vindo do provedor
  if (/^[A-Za-z0-9+/=]{200,}$/.test(qr.replace(/\s/g, ''))) return `data:image/png;base64,${qr}`;
  return null;
}

/**
 * Cobrança gerada pela API: QR Pix + copia-e-cola, ou link da fatura/cartão.
 * Só mostra o que a API devolveu — nada decorativo.
 */
export function ChargeResult({ charge, totalCents }: { charge: PaymentCharge; totalCents?: number }) {
  const [copied, setCopied] = useState(false);
  const total = charge.total_cents ?? charge.amount_cents ?? totalCents;
  const img = charge.pix_qr_code ? qrSrc(charge.pix_qr_code) : null;
  const copyPaste = charge.pix_copy_paste || (!img ? charge.pix_qr_code : null);
  const paid = isConfirmedStatus(charge.status);
  const invoiceUrl = charge.invoice_url ?? charge.checkout_url;

  const copy = async () => {
    if (!copyPaste) return;
    try {
      await navigator.clipboard.writeText(copyPaste);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch { /* usuário pode selecionar o texto manualmente */ }
  };

  return (
    <div className="rounded-3xl border border-brand-orange/25 bg-brand-orangeSoft/60 p-5">
      <p className="font-display text-lg font-extrabold">
        {paid ? 'Pagamento confirmado!' : 'Cobrança gerada'}
        {total != null && <span className="text-brand-orange"> · {brl(total)}</span>}
      </p>
      <p className="mt-0.5 text-sm text-brand-muted">
        Status: {PAYMENT_STATUS_LABEL[charge.status] ?? charge.status}
        {!paid && ' — a confirmação aparece aqui assim que o provedor aprovar.'}
      </p>

      {img && (
        <img src={img} alt="QR Code Pix para pagamento"
          className="mx-auto mt-4 h-56 w-56 rounded-2xl bg-white p-3 shadow-soft" />
      )}
      {copyPaste && (
        <div className="mt-4">
          <p className="label">Pix copia e cola</p>
          <p className="max-h-24 overflow-y-auto break-all rounded-2xl bg-white p-3 font-mono text-xs leading-relaxed">
            {copyPaste}
          </p>
          <Button block className="mt-3" onClick={copy}>
            {copied ? <><Check className="h-5 w-5" /> Código copiado</> : <><Copy className="h-5 w-5" /> Copiar código Pix</>}
          </Button>
        </div>
      )}
      {invoiceUrl && (
        <a href={invoiceUrl} target="_blank" rel="noopener noreferrer" className="mt-4 block">
          <Button block variant={copyPaste || img ? 'outline' : 'primary'}>
            <ExternalLink className="h-5 w-5" /> Abrir página de pagamento
          </Button>
        </a>
      )}
      {!img && !copyPaste && !invoiceUrl && !paid && (
        <div className="mt-3"><Alert tone="orange">A cobrança foi criada, mas o provedor não devolveu QR nem link. Atualize a tela em instantes para ver o status.
        </Alert></div>
      )}
    </div>
  );
}
