import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/cn';

/** Itens por página em todo histórico do app (pedido do dono: máximo 4). */
export const HISTORY_PAGE_SIZE = 4;

/**
 * Paginação de histórico no front: a lista já vem do servidor (limitada nas
 * rotas) e aqui só fatiamos em páginas de 4 para a tela não ficar longa.
 * Totais/resumos continuam calculados sobre a lista inteira por quem chama.
 * Trocar filtro/período (resetDeps) volta para a página 1; se a lista
 * encolher, a página é presa na última válida em vez de mostrar vazio.
 */
export function usePagination<T>(items: T[], resetDeps: unknown[] = []) {
  const [page, setPage] = useState(1);
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / HISTORY_PAGE_SIZE));

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setPage(1); }, resetDeps);
  useEffect(() => { if (page > totalPages) setPage(totalPages); }, [page, totalPages]);

  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(
    () => items.slice((safePage - 1) * HISTORY_PAGE_SIZE, safePage * HISTORY_PAGE_SIZE),
    [items, safePage],
  );
  return { pageItems, page: safePage, setPage, total, totalPages };
}

interface PaginationProps {
  page: number;
  totalPages: number;
  total: number;
  onPage: (page: number) => void;
  /** Fundo escuro (telas do motoboy/Admin). */
  dark?: boolean;
  className?: string;
}

/** Anterior/próxima + "Página X de Y · N itens". Some se couber numa página. */
export function Pagination({ page, totalPages, total, onPage, dark, className }: PaginationProps) {
  if (totalPages <= 1) return null;
  const btn = cn(
    'grid h-11 min-h-[44px] w-11 min-w-[44px] place-items-center rounded-full transition active:scale-95 disabled:opacity-30 disabled:active:scale-100',
    dark ? 'bg-white/10 text-white' : 'bg-brand-bg text-brand-black ring-1 ring-black/5',
  );
  return (
    <nav aria-label="Paginação do histórico"
      className={cn('mt-3 flex items-center justify-between gap-3', className)}>
      <button type="button" aria-label="Página anterior" disabled={page <= 1}
        onClick={() => onPage(page - 1)} className={btn}>
        <ChevronLeft className="h-5 w-5" />
      </button>
      <p className={cn('text-center text-xs font-semibold', dark ? 'text-white/60' : 'text-brand-muted')}>
        Página {page} de {totalPages}
        <span className={dark ? 'text-white/40' : 'text-brand-muted/70'}> · {total} {total === 1 ? 'item' : 'itens'}</span>
      </p>
      <button type="button" aria-label="Próxima página" disabled={page >= totalPages}
        onClick={() => onPage(page + 1)} className={btn}>
        <ChevronRight className="h-5 w-5" />
      </button>
    </nav>
  );
}
