import { describe, expect, it } from 'vitest';
import { classifyCreditTx } from './wallet';

describe('classifyCreditTx (extrato da carteira do lojista)', () => {
  it('classifica recarga, corrida e estorno pelo kind da API', () => {
    expect(classifyCreditTx('recharge_credit')).toBe('recharge');
    expect(classifyCreditTx('delivery_debit')).toBe('delivery');
    expect(classifyCreditTx('delivery_refund')).toBe('refund');
    expect(classifyCreditTx('admin_credit')).toBe('other');
    expect(classifyCreditTx('admin_debit')).toBe('other');
  });
  it('usa a descrição quando o kind é genérico', () => {
    expect(classifyCreditTx('credit', 'Recarga via Pix')).toBe('recharge');
    expect(classifyCreditTx('credit', 'Estorno de corrida cancelada')).toBe('refund');
  });
});
