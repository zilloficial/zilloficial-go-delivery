/**
 * Comprovante só como link https com host. Webhook sem assinatura
 * (InfinitePay) grava receipt_url do payload: sem esta trava,
 * javascript:/phishing virava link clicável no Admin/lojista/motoboy.
 */
export function safeReceiptUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || !url.hostname) return null;
    return url.toString().slice(0, 500);
  } catch {
    return null;
  }
}
