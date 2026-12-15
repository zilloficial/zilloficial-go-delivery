import { Eye, X } from 'lucide-react';
import { usePreviewMode } from '@/hooks/useAppVersion';

/**
 * Faixa discreta do modo Prévia: só o Super Admin que ligou a prévia vê.
 * Fica por cima de qualquer tela enquanto ele navega conferindo as
 * mudanças ainda não publicadas, com saída em um toque.
 */
export function PreviewBanner() {
  const { active, disable } = usePreviewMode();
  if (!active) return null;
  return (
    <div className="fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 md:bottom-6" role="status">
      <div className="flex items-center gap-3 rounded-full bg-black/90 py-2 pl-4 pr-2 text-sm font-semibold text-white shadow-xl ring-1 ring-white/20">
        <Eye className="h-4 w-4 shrink-0 text-orange-400" />
        <span>Prévia — ainda não publicada</span>
        <button
          type="button"
          onClick={disable}
          className="flex items-center gap-1 rounded-full bg-white/10 px-3 py-1 text-xs font-bold transition hover:bg-white/20"
        >
          <X className="h-3.5 w-3.5" />Sair da prévia
        </button>
      </div>
    </div>
  );
}
