# Controle de gastos com IA

Estado em 2026-12-16: o GO Delivery **não tem chamada paga de IA** e nenhum
provedor real está ligado. A porta única (`POST /ai/run`, servidor) nasce
**desligada e pausada, com orçamento zero** — sem orçamento, toda chamada é
bloqueada antes de qualquer provedor.

## Como ajustar os limites
Admin › Configurações › **IA — controle de gastos** (só superadmin altera;
fica na auditoria quem pausou/reativou e quando):

- Teto por dia e por mês em BRL, fuso America/Cuiaba.
- **Pausar IA agora** é o desligamento de emergência: nenhuma chamada chega
  ao provedor, inclusive filas e novas tentativas.
- Valores **sugeridos** para começar (R$ 5,00/dia, R$ 50,00/mês) são só
  sugestão — o configurado é o que está nos campos, hoje R$ 0,00.

Cotas por usuário/empresa, limite por minuto, tamanho de entrada/resposta e
cache isolado ficam em `app_settings.ai_controls` (migration 0037) e são
aplicados em `server/src/ai.ts` antes da reserva atômica do custo máximo
(função SQL `ai_reserve`, com advisory lock).

## Conferir a fatura
Quando um provedor real for ligado, o gasto registrado fica em `ai_usage`
(operação, usuário, empresa, modelo, tokens, custo reservado/confirmado,
horário — **sem mensagens**). Cobrança incerta mantém a reserva com status
`uncertain` até conferir o extrato do provedor. Alertas ao admin em
50%/80%/100% do teto do dia ficam em `ai_alerts` (um por faixa/período,
com tentativas de reenvio).

## Ligar um provedor (futuro, decisão do dono)
1. Chave só em variável protegida do servidor — nunca no front, nunca em log.
2. Implementar o provedor em `server/src/routes/ai.ts` no lugar do simulado.
3. Cadastrar a tarefa em `AI_TASKS` com custo máximo e modelo econômico.
4. Definir os tetos no Admin e reativar.

`AI_PROVIDER=simulated` existe só para dev/teste e não cobra nada.

## Reverter
Pausar no Admin já corta tudo sem deploy. Para remover o código, reverta o
commit desta frente; as tabelas `ai_usage`/`ai_alerts`/`ai_cache` podem
ficar (não afetam o resto do app) ou ser apagadas manualmente.

## Testes
```
cd server && npm run build && node --test tests/ia_custos_test.mjs
```
Inclui o critério de aceite: saldo R$ 1,00 e duas solicitações simultâneas
de R$ 0,70 → só uma chega ao provedor simulado; IA pausada → nenhuma.
