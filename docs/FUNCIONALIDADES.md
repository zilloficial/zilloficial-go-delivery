# Funcionalidades

Legenda: ✅ validado por teste automatizado · 🟢 implementado e verificado (tipos/render) · 🔑 implementado, aguardando credencial para validar ponta a ponta

## Geral
- 🟢 Landing page, splash (fundo preto, logo animada, slogan), boas-vindas com mascote
- 🟢 Logo e mascote oficiais (recortes sem alteração do desenho), paleta e tipografia da marca
- 🟢 Responsivo (celular, tablet, desktop), navegação inferior fixa, bottom sheets
- 🟢 PWA: manifest, ícones oficiais, service worker sem cache de dados, tela offline, instalação Android e instruções no iPhone
- 🟢 Publicação de versão controlada pelo painel (Admin › Versão do app): prepara a próxima versão em preview só para a equipe e o aviso "Nova versão disponível" só aparece aos usuários depois do clique em "Publicar versão"; funcionalidades novas podem ficar atrás de `useFeatureReleased('x.y.z')` até a publicação
- 🟢 Estados vazios elegantes e valores zerados reais (sem números inventados)

## Autenticação e segurança
- ✅ Cadastro com perfil (lojista/motoboy), aceite de termos registrado
- ✅ Controle de acesso por perfil no banco (RLS em todas as tabelas) e nas rotas do app
- ✅ Campos sensíveis (aprovação, saldo, comissão, status financeiro) bloqueados para o usuário
- 🟢 Login com limite de tentativas no servidor (5/min por e-mail, 20/min por IP)
- 🔑 Confirmação de e-mail e recuperação de senha (Supabase Auth + SMTP)
- 🟢 Máscaras e validação de CPF, CNPJ, telefone, CEP, placa e senha
- 🟢 Exclusão de conta (LGPD), com anonimização e remoção de documentos
- ✅ Documentos em bucket privado; URLs assinadas com expiração
- 🟢 Logs de auditoria nas ações sensíveis

## Lojista
- ✅ Cadastro em 3 etapas com endereço ajustável no mapa, salvo como ponto de coleta
- 🟢 Painel com mapa, indicador de disponibilidade (apenas contagem real), botão "Chamar motoboy", indicadores do dia e últimas entregas
- 🔑 Solicitação em 4 etapas, com autocomplete (Places), marcador arrastável e resumo com rota real
- ✅ Tela "procurando entregador" com radar e mascote, substituída automaticamente quando alguém aceita
- ✅ Acompanhamento em tempo real: entregador, moto, placa, posição, rota, previsão, ligar, WhatsApp e linha do tempo com 9 marcos
- ✅ Várias entregas simultâneas
- ✅ Cancelamento por estágio com motivo e estorno automático; nova busca sem nova cobrança; confirmação de devolução
- 🟢 Financeiro: hoje/semana/mês, histórico, filtros por período, status de pagamento, comprovantes, exportação PDF e CSV

## Motoboy
- ✅ Cadastro em 5 etapas (dados, fotos, CNH com validade, CRLV, moto, Pix); análise sem aprovação automática
- 🔑 Integração com serviço de verificação de identidade (contrato pronto)
- ✅ Online/offline com sessão e tempo online; bloqueio se não aprovado ou com CNH vencida
- 🟢 Painel com mapa (~75% da tela), centralizar, indicador de conexão, ganhos, entregas, tempo online e km do dia
- ✅ Card de nova entrega com valor líquido em destaque, coleta, percurso, bairro, tempo, tipo, rota e contagem de 20 s
- 🟢 Alerta sonoro e vibração (quando suportados)
- ✅ Fluxo em 5 etapas: Google Maps/Waze, falar com lojista, chegada, retirada, destino, confirmação por código ou foto, tela de sucesso com o mascote
- ✅ Ocorrências: desistência antes da coleta (nova busca), destinatário ausente ou endereço incorreto (devolução), problema na moto, falha de GPS
- ✅ Carteira: disponível, pendente, extrato, repasses; 🟢 gráfico por período
- 🔑 Repasse semanal via Pix (Asaas `/transfers`) com identificador único

## Distribuição e geolocalização
- ✅ Busca PostGIS dos elegíveis mais próximos (aprovado, online, localização recente, sem entrega ativa, no raio)
- ✅ Raio progressivo 2 → 4 → 6 → 10 km e encerramento sem entregador
- ✅ Aceite atômico (testado com concorrência real)
- 🟢 GPS com envio inteligente (5 s/15 m em entrega; 20 s/60 m livre), fila de reenvio, Wake Lock, aviso de localização desatualizada
- 🟢 Estrutura para versão nativa com Capacitor (ver NATIVO.md)

## Pagamentos
- ✅ Busca só após pagamento confirmado pelo provedor; webhook idempotente; nenhuma aprovação simulada
- 🔑 Cobrança Pix (QR + copia e cola) e cartão (página segura do Asaas); estornos; sandbox e produção separados
- ✅ Razão contábil (`financial_transactions`) com chave de idempotência em cada movimento

## Notificações
- ✅ Notificações internas geradas pelo banco para cada evento do lojista e do motoboy
- 🟢 Central com histórico, data/hora e marcação de leitura, em tempo real
- 🔑 Web Push (VAPID) via Database Webhook

## Painel administrativo (backend próprio)
- ✅ Superadmin com primeiro acesso por e-mail + código de ativação definidos no servidor (`SUPERADMIN_EMAIL`, `SUPERADMIN_SETUP_CODE`), uma única vez; senha criada na hora
- ✅ Equipe por link de convite (7 dias, uso único, enviado por WhatsApp), com permissões por área; só o superadmin concede "Equipe" ou superadmin
- ✅ Visão geral (entregas, faturamento, receita, descontos, motoboys online no mapa, aprovações e estornos pendentes, gráfico de 14 dias)
- ✅ Motoboys: documentos, aprovar/reprovar com motivo, bloquear · Lojistas: dados, volume, bloquear
- ✅ Entregas: lista, linha do tempo, comprovante, cancelamento pela equipe com estorno, CSV
- ✅ Financeiro: pagamentos, estornos, repasses, comissão do mês, saldos a repassar
- ✅ Avisos em massa para lojistas e motoboys
- ✅ Tarifas com simulação e histórico · configurações de operação · auditoria
- ✅ Conta bloqueada não opera e perde as sessões abertas
