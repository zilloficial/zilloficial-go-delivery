import { useState } from 'react';
import { Check, Copy, CreditCard, ExternalLink, QrCode } from 'lucide-react';
import { Alert, Button, Chips } from '@/components/ui';
import { brl } from '@/lib/format';
import { PAYMENT_STATUS_LABEL, type PayMethod, type PaymentCharge } from '@/lib/monetization';

/** Escolha Pix / cartão de crédito (mesma em assinatura e recarga). */
export function PayMethodPicker({ value, onChange }: { value: PayMethod; onChange: (v: PayMethod) => void }) {
  return (
    <Chips value={value} onChange={onChange} options={[
      { value: 'pix', label: 'Pix', icon: <QrCode className="h-4 w-4" /> },
      { value: 'credit_card', label: 'Cartão de crédito', icon: <CreditCard className="h-4 w-4" /> },
    ]} />
  );
}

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
  const paid = ['paid', 'confirmed', 'approved'].includes(charge.status);

  const copy = async () => {
    if (!copyPaste) return;
    try {
      await navigator.clipboard.writeText(copyPaste);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch { /* usuário pode selecionar o texto manualmente */ }
  };

  return (
    <div className="rounded-3xl border border-brand-orange/25 bg-orange-50/60 p-5">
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
      {charge.invoice_url && (
        <a href={charge.invoice_url} target="_blank" rel="noopener noreferrer" className="mt-4 block">
          <Button block variant={copyPaste || img ? 'outline' : 'primary'}>
            <ExternalLink className="h-5 w-5" /> Abrir página de pagamento
          </Button>
        </a>
      )}
      {!img && !copyPaste && !charge.invoice_url && !paid && (
        <div className="mt-3"><Alert tone="orange">A cobrança foi criada, mas o provedor não devolveu QR nem link. Atualize a tela em instantes para ver o status.
        </Alert></div>
      )}
    </div>
  );
}
