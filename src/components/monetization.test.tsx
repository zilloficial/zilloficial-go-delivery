import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiPost } from '@/lib/api';
import { CheckoutWaiting, useCheckoutReturn, usePaymentPolling } from './monetization';

vi.mock('@/lib/api', () => ({ apiPost: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  window.history.replaceState(null, '', '/');
});

describe('usePaymentPolling (tela de espera InfinitePay)', () => {
  it('consulta a cada ~4s até confirmar e para', async () => {
    vi.useFakeTimers();
    const fetchStatus = vi.fn()
      .mockResolvedValueOnce({ status: 'pending', expires_at: null })
      .mockResolvedValue({ status: 'confirmed', expires_at: null });
    const onStatus = vi.fn();
    const { result } = renderHook(() => usePaymentPolling({
      pollKey: 'rec-1', initialStatus: 'pending', fetchStatus, onStatus,
    }));
    expect(result.current.phase).toBe('waiting');

    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(fetchStatus).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toBe('waiting');

    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(result.current.phase).toBe('confirmed');
    expect(onStatus).toHaveBeenLastCalledWith({ status: 'confirmed', expires_at: null });

    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(fetchStatus).toHaveBeenCalledTimes(2); // parou de consultar
  });

  it('erro de consulta não encerra a espera; timeout após ~10 min', async () => {
    vi.useFakeTimers();
    const fetchStatus = vi.fn().mockRejectedValue(new Error('rede caiu'));
    const { result } = renderHook(() => usePaymentPolling({
      pollKey: 'rec-2', initialStatus: 'pending', fetchStatus, onStatus: vi.fn(),
    }));
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(result.current.phase).toBe('waiting');
    expect(result.current.pollError).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60_000); });
    expect(result.current.phase).toBe('timeout');
  });

  it('verificar de novo retoma a janela e pode confirmar', async () => {
    vi.useFakeTimers();
    const fetchStatus = vi.fn().mockResolvedValue({ status: 'expired', expires_at: null });
    const { result } = renderHook(() => usePaymentPolling({
      pollKey: 'rec-3', initialStatus: 'pending', fetchStatus, onStatus: vi.fn(),
    }));
    await act(async () => { await vi.advanceTimersByTimeAsync(4_000); });
    expect(result.current.phase).toBe('expired');

    fetchStatus.mockResolvedValue({ status: 'confirmed', expires_at: null });
    await act(async () => { result.current.checkNow(); });
    expect(result.current.phase).toBe('confirmed');
  });

  it('já confirmado na criação não consulta', async () => {
    vi.useFakeTimers();
    const fetchStatus = vi.fn();
    const { result } = renderHook(() => usePaymentPolling({
      pollKey: 'rec-4', initialStatus: 'confirmed', fetchStatus, onStatus: vi.fn(),
    }));
    expect(result.current.phase).toBe('confirmed');
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(fetchStatus).not.toHaveBeenCalled();
  });
});

describe('useCheckoutReturn (retorno do checkout)', () => {
  it('repassa os params uma vez ao servidor e limpa a URL', async () => {
    window.history.replaceState(null, '',
      '/lojista/financeiro?order_nsu=abc&transaction_nsu=tx1&slug=inv-9&capture_method=pix');
    vi.mocked(apiPost).mockResolvedValue({ status: 'confirmed', kind: 'recharge' });
    const onResult = vi.fn();
    const { result } = renderHook(() => useCheckoutReturn(onResult));

    await waitFor(() => expect(result.current.result).toEqual({ status: 'confirmed', kind: 'recharge' }));
    expect(apiPost).toHaveBeenCalledTimes(1);
    expect(apiPost).toHaveBeenCalledWith('/payments/infinitepay/confirm-return', {
      order_nsu: 'abc', transaction_nsu: 'tx1', slug: 'inv-9',
    });
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('');
    expect(result.current.params?.capture_method).toBe('pix');
  });

  it('sem params de retorno não chama o servidor', async () => {
    window.history.replaceState(null, '', '/lojista/financeiro');
    const { result } = renderHook(() => useCheckoutReturn());
    expect(result.current.params).toBeNull();
    expect(apiPost).not.toHaveBeenCalled();
  });
});

describe('CheckoutWaiting', () => {
  it('esperando: botão abre o checkout em nova aba e o link fica na tela', () => {
    render(<CheckoutWaiting phase="waiting" totalCents={5000}
      checkoutUrl="https://checkout.infinitepay.io/x" onCheckAgain={() => undefined} />);
    const links = screen.getAllByRole('link');
    expect(links[0]).toHaveAttribute('href', 'https://checkout.infinitepay.io/x');
    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(screen.getByText(/Pagar com Pix ou cartão/)).toBeInTheDocument();
    expect(screen.getByText(/Aguardando pagamento/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Verificar de novo/ })).toBeInTheDocument();
  });

  it('confirmado: mostra Pago ✅ com valor e método', () => {
    render(<CheckoutWaiting phase="confirmed" totalCents={9990} captureMethod="pix"
      confirmedDetail="Saldo disponível agora: R$ 45,00." />);
    expect(screen.getByText(/Pago ✅/)).toBeInTheDocument();
    expect(screen.getByText(/via Pix/)).toBeInTheDocument();
    expect(screen.getByText(/Saldo disponível agora/)).toBeInTheDocument();
  });

  it('cancelar cobrança: confirma em duas etapas e avisa que pagamento feito credita', async () => {
    const onCancel = vi.fn().mockResolvedValue(undefined);
    render(<CheckoutWaiting phase="waiting" totalCents={5000}
      checkoutUrl="https://checkout.infinitepay.io/x" onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: /Cancelar cobrança/ }));
    expect(screen.getByText(/Cancelar esta cobrança\?/)).toBeInTheDocument();
    expect(screen.getByText(/não apaga pagamento feito/)).toBeInTheDocument();
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Sim, cancelar/ }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
  });

  it('timeout: mensagem honesta e verificar de novo', () => {
    render(<CheckoutWaiting phase="timeout" checkoutUrl="https://checkout.infinitepay.io/x"
      onCheckAgain={() => undefined} />);
    expect(screen.getByText(/Ainda não confirmamos o pagamento/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Verificar de novo/ })).toBeInTheDocument();
  });
});
