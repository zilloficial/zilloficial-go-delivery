<p align="center"><img src="docs/brand/logo-original.png" width="120" alt="GO Delivery" /></p>

# GO Delivery

**Você vende. A gente entrega.**

Plataforma de logística urbana que conecta **lojistas** a **motoboys** disponíveis na região para entregas sob demanda. São só dois perfis: sem marketplace, cardápio, carrinho, app de consumidor ou painel administrativo.

| | |
|---|---|
| Frontend | React 18 · TypeScript · Vite · Tailwind CSS · componentes no padrão shadcn/ui · Framer Motion · Lucide |
| Backend | Supabase (PostgreSQL + PostGIS, Auth, Realtime, Storage, Edge Functions em Deno) |
| Mapas | MapLibre GL + OpenStreetMap/OpenFreeMap · rotas OSRM (maplibre-gl-directions) · busca Nominatim |
| Pagamentos | Asaas (Pix e cartão), webhooks autenticados e idempotentes |
| Notificações | Web Push (VAPID) + central interna em tempo real |
| App | PWA instalável (Android e iPhone), com estrutura pronta para Capacitor |

## Estrutura

```
src/
  pages/public      landing, splash, boas-vindas, login, recuperação, termos, 404
  pages/merchant    cadastro em etapas, painel, solicitar entrega, acompanhamento, entregas, financeiro, perfil
  pages/courier     cadastro + documentos, painel com mapa, oferta com contagem, fluxo da entrega, ganhos, perfil
  components        UI, marca (logo/mascote oficiais), mapa, layout
  hooks / lib       auth, realtime, GPS, formatação, exportação PDF/CSV, push
supabase/
  migrations        schema, funções de negócio, RLS/Storage/Realtime/cron
  functions         Edge Functions (cotação, criação, webhook Asaas, cancelamento, código, push, cron, verificação, exclusão, login)
  tests             testes de banco (fluxo completo + aceite simultâneo)
public/             manifest, service worker, ícones, página offline
docs/               credenciais, API, deploy, testes, funcionalidades, versão nativa
```

## Rodando localmente

```bash
npm install
cp .env.example .env.local      # preencha VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY
npm run dev
```

Backend (com a [CLI do Supabase](https://supabase.com/docs/guides/cli)):

```bash
supabase link --project-ref SEU_REF
supabase db push                       # aplica as migrations
supabase functions deploy              # publica todas as Edge Functions
supabase secrets set --env-file .env.functions
```

## Testes

```bash
npm test          # unitários: frete, comissão, raio de busca, validações, polyline
npm run test:db   # banco real (PostgreSQL 16 + PostGIS): 66 verificações + 5 rodadas de aceite simultâneo
npm run build     # typecheck + build de produção
```

## Prévia antes de publicar (Super Admin)

O deploy coloca o código novo no ar, mas lojista/motoboy só veem as
mudanças atrás de feature flag depois do clique em **Atualizar** em
Admin › Versão do app. Antes de publicar, o Super Admin confere no
próprio perfil: na mesma aba, **Ver prévia** liga o modo Prévia só na
conta dele (faixa "Prévia — ainda não publicada" na tela, com
**Sair da prévia**). Sem prévia, ele vê o app como usuário comum;
usuário comum nunca vê a prévia. Publicar desliga a prévia sozinha.

Para marcar uma mudança nova para prévia, envolva o trecho novo com a
próxima versão e suba a versão no `package.json` antes do deploy:

```tsx
const mostrarNovo = useFeatureReleased('1.4.0'); // @/hooks/useAppVersion
{mostrarNovo ? <TelaNova /> : <TelaAtual />}
```

## Documentação

- [Credenciais externas pendentes](docs/CREDENCIAIS.md)
- [Deploy](docs/DEPLOY.md)
- [API: Edge Functions e funções SQL](docs/API.md)
- [Relatório de testes](docs/TESTES.md)
- [Funcionalidades validadas](docs/FUNCIONALIDADES.md)
- [Versão nativa (Capacitor)](docs/NATIVO.md)

## Regras de negócio principais

- **Frete** calculado no servidor pela rota real (Google Routes, modo moto): `R$ 8,00 + max(0, km − 2) × R$ 2,00`, em centavos. O adicional é arredondado para cima ao centavo; a comissão de 15% usa arredondamento half-up. A tarifa aplicada fica gravada em cada entrega. Os valores mudam na tabela `pricing_settings`, sem tocar no código.
- **Busca** começa só após o pagamento ser confirmado pelo webhook do Asaas. O raio cresce de 2 para 4, 6 e 10 km (0, 15, 30 e 60 s) e a busca encerra sem entregador após 120 s.
- **Aceite atômico**: o primeiro motoboy leva a entrega e os demais recebem recusa. Um índice único garante uma entrega ativa por motoboy.
- **Privacidade**: o lojista vê só a contagem de motoboys disponíveis. A posição do entregador aparece apenas durante a entrega ativa dele.
- **Sem dados fictícios**: integrações sem credenciais ficam visivelmente indisponíveis.
