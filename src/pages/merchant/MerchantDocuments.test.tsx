import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { MerchantDocuments } from './MerchantDocuments';
import type { Merchant } from '@/hooks/useMerchant';

vi.mock('@/lib/api', () => ({ apiPost: vi.fn() }));
vi.mock('@/lib/storage', () => ({ uploadFile: vi.fn() }));

const shop = {
  id: 'm1', trade_name: 'Loja Teste', legal_name: null, cnpj: null,
  segment: 'Restaurante', what_sells: 'Lanches e pizzas', logo_path: null,
  business_phone: null, document_status: 'pending', document_notes: null,
} as Merchant;

describe('MerchantDocuments (fachada + o que vende)', () => {
  it('mostra os 4 documentos, a foto da fachada e o campo do que vende', () => {
    render(<MemoryRouter><MerchantDocuments shop={shop} hasAddress reload={() => undefined} /></MemoryRouter>);
    expect(screen.getByText('Certificado CCMEI ou contrato social')).toBeTruthy();
    expect(screen.getByText('Foto da fachada da loja')).toBeTruthy();
    expect(screen.getByDisplayValue('Lanches e pizzas')).toBeTruthy();
    // Sem os arquivos, não envia para análise.
    expect((screen.getByText('Enviar para análise') as HTMLButtonElement).disabled).toBe(true);
  });
});
