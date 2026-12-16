import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { installExternalLinkGuard, isUniversalLink, openExternal } from './externalLink';

const ORIGIN = 'https://godelivery.shardweb.app';

describe('links externos no app instalado', () => {
  it('reconhece link universal (WhatsApp, Maps, Waze) e ignora o resto', () => {
    expect(isUniversalLink('https://wa.me/5566999999999', ORIGIN)).toBe(true);
    expect(isUniversalLink('https://www.google.com/maps/dir/?api=1&destination=-12,-55', ORIGIN)).toBe(true);
    expect(isUniversalLink('https://waze.com/ul?ll=-12,-55&navigate=yes', ORIGIN)).toBe(true);
    // Checkout/recibo é página web: continua em folha/aba separada.
    expect(isUniversalLink('https://checkout.infinitepay.io/abc', ORIGIN)).toBe(false);
    expect(isUniversalLink('https://www.google.com/search?q=go', ORIGIN)).toBe(false);
    expect(isUniversalLink('/entregador/ganhos', ORIGIN)).toBe(false);
  });

  it('no standalone, link universal vai direto ao app nativo (sem folha em branco)', () => {
    const assign = vi.fn(); const open = vi.fn();
    openExternal('https://wa.me/5566999999999', { standalone: true, assign, open });
    expect(assign).toHaveBeenCalledWith('https://wa.me/5566999999999');
    expect(open).not.toHaveBeenCalled();
  });

  it('no navegador, mantém aba nova; checkout idem mesmo no standalone', () => {
    const assign = vi.fn(); const open = vi.fn();
    openExternal('https://wa.me/5566999999999', { standalone: false, assign, open });
    openExternal('https://checkout.infinitepay.io/abc', { standalone: true, assign, open });
    expect(open).toHaveBeenCalledTimes(2);
    expect(assign).not.toHaveBeenCalled();
  });

  it('guarda de clique intercepta só link universal no standalone', () => {
    document.body.innerHTML = `
      <a id="wa" href="https://wa.me/5566999999999" target="_blank">WhatsApp</a>
      <a id="ck" href="https://checkout.infinitepay.io/abc" target="_blank">Pagar</a>`;
    const assign = vi.fn();
    const off = installExternalLinkGuard(document, () => true, assign);
    const wa = document.getElementById('wa')!;
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    wa.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(assign).toHaveBeenCalledWith('https://wa.me/5566999999999');
    const ckEv = new MouseEvent('click', { bubbles: true, cancelable: true });
    document.getElementById('ck')!.dispatchEvent(ckEv);
    expect(ckEv.defaultPrevented).toBe(false);
    off();
  });
});

describe('app instalado abre standalone (sem cair no Safari)', () => {
  it('manifesto é fixo no index.html, não injetado via JS em algumas telas', () => {
    const html = readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    expect(html).toContain('<link rel="manifest" href="/manifest.json" />');
    expect(html).toContain('name="mobile-web-app-capable"');
    const layout = readFileSync(path.join(process.cwd(), 'src/components/layout.tsx'), 'utf8');
    expect(layout).not.toContain("manifest.rel = 'manifest'");
  });
  it('manifest standalone com scope cobrindo o app inteiro', () => {
    const manifest = JSON.parse(readFileSync(path.join(process.cwd(), 'public/manifest.json'), 'utf8'));
    expect(manifest.display).toBe('standalone');
    expect(manifest.scope).toBe('/');
    expect(manifest.start_url).toBe('/app');
  });
});
