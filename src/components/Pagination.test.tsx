import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HISTORY_PAGE_SIZE, Pagination, usePagination } from './Pagination';

const items = Array.from({ length: 10 }, (_, i) => i + 1);

describe('usePagination (históricos de 4 em 4)', () => {
  it('mostra no máximo 4 por página e navega até o fim', () => {
    const { result } = renderHook(() => usePagination(items));
    expect(HISTORY_PAGE_SIZE).toBe(4);
    expect(result.current.pageItems).toEqual([1, 2, 3, 4]);
    expect(result.current.total).toBe(10);
    expect(result.current.totalPages).toBe(3);

    act(() => result.current.setPage(2));
    expect(result.current.pageItems).toEqual([5, 6, 7, 8]);

    act(() => result.current.setPage(3));
    expect(result.current.pageItems).toEqual([9, 10]);
  });

  it('trocar filtro/período volta para a página 1', () => {
    const { result, rerender } = renderHook(
      ({ filter }) => usePagination(items, [filter]),
      { initialProps: { filter: 'mes' } },
    );
    act(() => result.current.setPage(3));
    expect(result.current.page).toBe(3);
    rerender({ filter: 'semana' });
    expect(result.current.page).toBe(1);
    expect(result.current.pageItems).toEqual([1, 2, 3, 4]);
  });

  it('lista que encolhe prende na última página válida, sem vazio', () => {
    const { result, rerender } = renderHook(
      ({ list }) => usePagination(list),
      { initialProps: { list: items } },
    );
    act(() => result.current.setPage(3));
    rerender({ list: [1, 2, 3, 4, 5] });
    expect(result.current.page).toBe(2);
    expect(result.current.pageItems).toEqual([5]);
  });
});

describe('Pagination', () => {
  it('mostra posição e total, anterior/próxima funcionam', () => {
    const pages: number[] = [];
    render(<Pagination page={2} totalPages={3} total={10} onPage={(p) => pages.push(p)} />);
    expect(screen.getByText(/Página 2 de 3/)).toBeTruthy();
    expect(screen.getByText(/10 itens/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Próxima página'));
    fireEvent.click(screen.getByLabelText('Página anterior'));
    expect(pages).toEqual([3, 1]);
  });

  it('some quando cabe numa página só (≤4 itens)', () => {
    const { container } = render(
      <Pagination page={1} totalPages={1} total={4} onPage={() => undefined} />,
    );
    expect(container.firstChild).toBeNull();
  });
});
