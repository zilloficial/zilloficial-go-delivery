import { Component, type ReactNode } from 'react';
import { autoReloadOnce, isChunkLoadError } from '@/lib/recovery';

interface Props { children: ReactNode; resetKey?: string }
interface State { error: Error | null; reloading: boolean }

/**
 * Nunca tela branca: erro de render ou chunk antigo após deploy cai aqui.
 * Chunk antigo → recarrega uma vez buscando a versão nova (trava anti-loop
 * em lib/recovery). Outro erro → tela amigável com recuperação manual.
 * Trocar de aba (resetKey = rota) limpa o erro e tenta de novo.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, reloading: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('[go] erro de tela', error);
    if (isChunkLoadError(error)) {
      // Build antigo em cache: limpa e busca a versão nova sozinho.
      // Só mostra "Algo travou" se a trava anti-loop barrar.
      this.setState({ reloading: true });
      void autoReloadOnce().then((ok) => { if (!ok) this.setState({ reloading: false }); });
    }
  }

  componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null, reloading: false });
    }
  }

  render() {
    const { error, reloading } = this.state;
    if (!error) return this.props.children;
    return (
      <main className="grid min-h-dvh place-items-center bg-white p-6 text-center">
        <div className="max-w-sm">
          <img src="/mascote/go_14_bracos_cruzados.webp" alt="Mascote GO Delivery"
            className="mx-auto h-40 w-auto" />
          <h1 className="mt-4 font-display text-xl font-extrabold">
            {reloading ? 'Atualizando o aplicativo…' : 'Algo travou por aqui'}
          </h1>
          <p className="mt-1 text-sm text-brand-muted">
            {reloading
              ? 'Saiu uma versão nova — já estamos buscando ela para você.'
              : 'Não é culpa sua. Recarregue para continuar de onde parou.'}
          </p>
          {!reloading && (
            <div className="mt-5 flex flex-col gap-2">
              <button type="button" onClick={() => { this.setState({ reloading: true }); void autoReloadOnce(Date.now(), true); }}
                className="h-12 rounded-2xl bg-go-gradient font-bold text-white">
                Recarregar
              </button>
              <button type="button" onClick={() => { window.location.href = '/app'; }}
                className="h-12 rounded-2xl bg-brand-bg font-bold">
                Voltar ao início
              </button>
            </div>
          )}
        </div>
      </main>
    );
  }
}
