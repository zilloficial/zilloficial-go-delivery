/**
 * Verdade do indicador de conexão do motoboy.
 *
 * "Conectado" = o aparelho tem rede E a GOLEVA está alcançável por algum canal:
 * o tempo real (SSE) ou as leituras normais da API (polling de ofertas).
 * O SSE pode cair sozinho (proxy reciclando stream, troca de rede) com a
 * API respondendo e as ofertas chegando pelo polling — nesse caso o topo
 * NÃO pode mostrar "Sem conexão" em vermelho com o motoboy online.
 * Sem rede, ou com SSE e API fora, aí sim é sem conexão de verdade.
 */
export function courierConnected(opts: { net: boolean; realtimeOk: boolean; apiOk: boolean }): boolean {
  return opts.net && (opts.realtimeOk || opts.apiOk);
}
