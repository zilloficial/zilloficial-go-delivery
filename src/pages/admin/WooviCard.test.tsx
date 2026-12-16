import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiGet, apiPost, apiPut } from '@/lib/api';
import { WooviCard, type WooviAdminView } from './WooviCard';

vi.mock('@/lib/api', () => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn() }));

const VIEW: WooviAdminView = {
  enabled: false, key_configured: false, webhook_configured: false,
  recharge_provider: 'infinitepay', withdraw_mode: 'both',
  withdraw_fee_policy: 'courier', withdraw_fee_cents: 100,
  withdraw_min_cents: 15000,
  counts: {
    eligible: 3, ativa: 2, pendente: 1, erro: 0, revisao: 0, sem_subconta: 0,
    creditos_pendentes: 1, creditos_erro: 0, creditos_pendentes_cents: 1200,
    saques_pendentes: 0, saques_erro: 0, saques_ciclo_cents: 20000,
    divida_cents: 0,
  },
  actionable: 2,
  saques_recentes: [{
    id: 's1', kind: 'courier', courier_name: 'Motoboy Teste', status: 'pago',
    bruto_cents: 15000, taxa_cents: 100, liquido_cents: 14900,
    created_at: '2026-12-16T12:00:00.000Z', paid_at: '2026-12-16T12:01:00.000Z',
    last_error: null,
  }],
};

afterEach(() => vi.clearAllMocks());

describe('WooviCard (Admin > Repasses)', () => {
  it('mostra integração desativada/sem chave e contagens, sem segredo', async () => {
    vi.mocked(apiGet).mockResolvedValue(VIEW);
    render(<WooviCard />);
    expect(await screen.findByText('Subcontas Woovi')).toBeTruthy();
    expect(screen.getByText('Integração desativada')).toBeTruthy();
    expect(screen.getByText('Chave no servidor: não')).toBeTruthy();
    expect(screen.getByText(/nenhuma chamada à Woovi acontece/)).toBeTruthy();
    expect(screen.getByText('2 de 3')).toBeTruthy();
    // Histórico bruto · taxa · líquido do saque de R$ 150.
    expect(screen.getByText(/149,00/)).toBeTruthy();
  });

  it('retry pede confirmação com a contagem antes de chamar', async () => {
    vi.mocked(apiGet).mockResolvedValue(VIEW);
    vi.mocked(apiPost).mockResolvedValue({ ...VIEW, ok: true });
    render(<WooviCard />);
    fireEvent.click(await screen.findByText(/Criar\/retry pendentes \(2\)/));
    expect(screen.getByText(/Tentar agora/)).toBeTruthy();
    expect(apiPost).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Sim, tentar agora'));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith(
      '/admin/monetization/woovi/process', {}));
  });

  it('mostra o motivo do erro da subconta, sem CPF/chave', async () => {
    vi.mocked(apiGet).mockResolvedValue({
      ...VIEW, enabled: true, key_configured: true,
      counts: { ...VIEW.counts, erro: 1 },
      subcontas_erro: [{
        courier_name: 'Motoboy Teste GO', status: 'erro',
        last_error: 'Chave Pix inválida ou não registrada',
        updated_at: '2026-12-16T17:39:00.000Z',
      }],
    });
    render(<WooviCard />);
    expect(await screen.findByText('Subconta com erro — motivo')).toBeTruthy();
    expect(screen.getByText(/Motoboy Teste GO/)).toBeTruthy();
    expect(screen.getByText('Chave Pix inválida ou não registrada')).toBeTruthy();
    expect(screen.getByText(/Erro não retenta sozinho/)).toBeTruthy();
  });

  it('trocar provedor de recarga salva pela API do Admin', async () => {
    vi.mocked(apiGet).mockResolvedValue(VIEW);
    vi.mocked(apiPut).mockResolvedValue({ ...VIEW, recharge_provider: 'woovi' });
    render(<WooviCard />);
    const select = await screen.findByDisplayValue(/InfinitePay — recarga automática/);
    fireEvent.change(select, { target: { value: 'woovi' } });
    await waitFor(() => expect(apiPut).toHaveBeenCalledWith(
      '/admin/monetization/woovi', { recharge_provider: 'woovi' }));
  });
});
