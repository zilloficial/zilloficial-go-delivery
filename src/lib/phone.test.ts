import { describe, expect, it } from 'vitest';
import { phoneLinks } from './phone';

describe('phoneLinks', () => {
  it('monta tel e WhatsApp com DDI 55 a partir de DDD + celular', () => {
    const p = phoneLinks('(66) 99999-0000', 'Olá, sou o entregador do GO Delivery com a sua entrega.');
    expect(p?.display).toBe('(66) 99999-0000');
    expect(p?.tel).toBe('tel:+5566999990000');
    expect(p?.whatsapp).toBe(
      'https://wa.me/5566999990000?text=Ol%C3%A1%2C%20sou%20o%20entregador%20do%20GO%20Delivery%20com%20a%20sua%20entrega.',
    );
  });

  it('aceita número já com DDI 55 e fixo de 10 dígitos', () => {
    expect(phoneLinks('5566999990000')?.tel).toBe('tel:+5566999990000');
    expect(phoneLinks('6635430000')?.display).toBe('(66) 3543-0000');
  });

  it('número curto/inválido não monta link', () => {
    expect(phoneLinks('99999')).toBeNull();
    expect(phoneLinks('123')).toBeNull();
    expect(phoneLinks('')).toBeNull();
    expect(phoneLinks(null)).toBeNull();
    expect(phoneLinks(undefined)).toBeNull();
  });
});
