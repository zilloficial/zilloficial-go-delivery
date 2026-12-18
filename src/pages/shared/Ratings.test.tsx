import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiGet, apiPut } from '@/lib/api';
import { DeliveryRatingCard } from './Ratings';

vi.mock('@/lib/api', () => ({ apiGet: vi.fn(), apiPut: vi.fn() }));

const get = vi.mocked(apiGet);
const put = vi.mocked(apiPut);

describe('avaliação da entrega definitiva (enviou, some e não apaga)', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('enviar some com o formulário e não deixa apagar/editar', async () => {
    get.mockResolvedValue({ can_rate: true, already_rated: false, rating: null });
    put.mockResolvedValue({ rating: { stars: 5, comment: null, updated_at: '2026-12-17' } });
    render(<DeliveryRatingCard deliveryId="d1" targetLabel="o motoboy" />);

    fireEvent.click(await screen.findByLabelText('5 estrelas'));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar avaliação' }));

    expect(await screen.findByText('Obrigado pela avaliação!')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /avaliação/i })).toBeNull();
    expect(screen.queryByLabelText('5 estrelas')).toBeNull();
    expect(screen.queryByPlaceholderText('Comentário (opcional)')).toBeNull();
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('reabrir a entrega já avaliada não traz o formulário de volta', async () => {
    get.mockResolvedValue({ can_rate: false, already_rated: true, rating: null });
    const { container } = render(<DeliveryRatingCard deliveryId="d1" targetLabel="o motoboy" />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.textContent).toBe('');
    expect(screen.queryByRole('button', { name: /avaliação/i })).toBeNull();
  });

  it('quem ainda não avaliou vê o formulário com o aviso de definitiva', async () => {
    get.mockResolvedValue({ can_rate: true, already_rated: false, rating: null });
    render(<DeliveryRatingCard deliveryId="d1" targetLabel="o lojista" dark />);
    expect(await screen.findByText(/não dá para apagar ou mudar/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Enviar avaliação' })).toBeTruthy();
  });
});
