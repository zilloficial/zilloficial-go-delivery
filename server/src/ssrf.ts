import dns from 'node:dns/promises';
import net from 'node:net';

/**
 * Anti-SSRF para URL informada pelo lojista (webhook de integração):
 * só https público. Bloqueia loopback, rede privada, link-local e
 * nomes internos — na gravação (literal) e na entrega (DNS resolvido,
 * contra rebinding simples) — e o fetch não segue redirect.
 */
function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 169 && b === 254)
      || (a === 100 && b >= 64 && b <= 127)
      || a >= 224;
  }
  const lower = ip.toLowerCase();
  return lower === '::1' || lower === '::'
    || lower.startsWith('fe8') || lower.startsWith('fe9')
    || lower.startsWith('fea') || lower.startsWith('feb')
    || lower.startsWith('fc') || lower.startsWith('fd')
    || lower.startsWith('::ffff:127.') || lower.startsWith('::ffff:10.')
    || lower.startsWith('::ffff:192.168.');
}

/** Checagem síncrona (gravação): https + host público literal. */
export function isPublicHttpsUrl(raw: string): boolean {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')
      || !host.includes('.')) return false;
  if (net.isIP(host) && isPrivateIp(host)) return false;
  return true;
}

/** Checagem completa antes de entregar: resolve DNS e recusa IP privado. */
export async function assertPublicHttpsUrl(raw: string): Promise<void> {
  if (!isPublicHttpsUrl(raw)) throw new Error('webhook_url não pública');
  const host = new URL(raw).hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return;
  const addresses = await dns.lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => isPrivateIp(a.address))) {
    throw new Error('webhook_url resolve para rede privada');
  }
}
