# Relatório de testes · 14/12/2026

Todos os testes rodam no CI (`.github/workflows/ci.yml`) a cada push.

## Resultado

| Suíte | Comando | Resultado |
|---|---|---|
| Unitários (Vitest) | `npm test` | **21/21** ✔ |
| Banco: fluxo completo (PostgreSQL 16 + PostGIS 3.4) | `npm run test:db` | **61/61** ✔ |
| Banco: aceite simultâneo (2 conexões reais, 5 rodadas) | `npm run test:db` | **5/5** ✔ |
| Tipos do frontend (tsc strict) | `npm run build` | sem erros ✔ |
| Tipos das 11 Edge Functions (Deno 2) | `deno check */index.ts` | sem erros ✔ |
| Build de produção | `npm run build` | ✔ |
| Renderização (Chrome headless, 390 px e 1366 px) | — | landing, splash, boas-vindas, cadastros, login, 404 ✔ |

## O que os testes de banco cobrem

Os testes rodam **como os papéis reais** (`authenticated` com o `auth.uid()` de cada usuário), passando pelo RLS:

- **Cadastro e perfis**: criação automática de perfil, carteira e aceite de termos; papel inválido recusado; endereço de coleta salvo como padrão.
- **Permissões**: o lojista não muda o próprio papel, não vê motoboys nem posições e não chama funções de motoboy. O motoboy não se aprova sozinho. Um lojista não vê dados de outro.
- **Cadastro de motoboy**: exige moto, documentos, Pix e foto. Vai para análise **sem aprovação automática**. Sem aprovação, não fica online.
- **Pagamento**: sem pagamento confirmado não há busca. Webhook duplicado é ignorado e a cobrança é registrada uma vez. Pagamento recusado não inicia a busca.
- **Distribuição**: ofertas aos motoboys dentro do raio, com valor líquido correto (R$ 20,00 → R$ 17,00). Antes do aceite, o motoboy não lê os dados do destinatário.
- **Aceite simultâneo**: em 5 rodadas com dois motoboys aceitando ao mesmo tempo em conexões separadas, houve sempre um único aceite e o outro recebeu recusa. *Esse teste encontrou e ajudou a corrigir um deadlock real*: a ordem de travamento agora é fixa, entrega antes da oferta.
- **Rastreamento**: o lojista vê a posição só durante a entrega ativa e para de ver ao concluir.
- **Fluxo da entrega**: transições fora de ordem são bloqueadas. A conclusão por foto exige o arquivo no Storage. O código de 4 dígitos é guardado só como hash, com tentativas limitadas.
- **Financeiro**: o ganho entra como pendente e é liberado uma única vez. A comissão de R$ 3,00 é registrada. A liquidação é idempotente. O repasse duplicado é bloqueado e o repasse com falha devolve o saldo.
- **Imprevistos**: cancelamento com motivo obrigatório e estorno automático. Desistência do motoboy reinicia a busca sem nova cobrança e sem reoferecer a ele. Sem aceite, a entrega fica "sem entregador" e a nova busca não gera nova cobrança.
- **Raio progressivo**: 2/4/6/10 km.

## Testes unitários

Frete (todos os exemplos da especificação: 2, 3, 4, 5 e 10 km, arredondamento e divisão 17/3), comissão half-up, soma das partes igual ao total em 366 distâncias, validação de configuração, raio progressivo, CPF/CNPJ/placa/telefone/senha e decodificação de polyline.

## Ainda não validado (depende de credenciais externas)

Estes fluxos estão implementados e com tipos verificados, mas só podem ser testados de ponta a ponta com as contas reais (ver [CREDENCIAIS.md](CREDENCIAIS.md)):

- chamadas reais ao Asaas (cobrança Pix/cartão, webhook, estorno, transferência), a validar no **sandbox**;
- Google Routes (cotação real), Maps e Places no navegador;
- envio do código pelo WhatsApp Cloud API;
- Web Push com o app fechado;
- e-mails de confirmação e recuperação de senha (Supabase Auth);
- instalação do PWA em aparelho físico Android e iPhone, e GPS em movimento;
- recuperação após perda de conexão em campo (a lógica de fila e reenvio existe, mas falta teste em aparelho).

Roteiro sugerido no sandbox: cadastrar um lojista e dois motoboys → aprovar via SQL → ficar online em dois celulares → solicitar entrega → pagar o Pix de teste no painel do Asaas → aceitar nos dois aparelhos ao mesmo tempo → concluir com foto → cancelar uma segunda entrega e conferir o estorno.
