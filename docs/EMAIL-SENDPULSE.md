# E-mail transacional — SendPulse

Decisão do dono (2026-12-16): os e-mails do GO Delivery saem pela
[SendPulse](https://login.sendpulse.com/), com remetente
**`contato@goleva.com.br`**. Fluxos ligados:

- **Redefinir senha** ("Esqueci minha senha"): link `/nova-senha?token=…`
  vale 1 hora, uso único.
- **Confirmação de e-mail no cadastro** (só com
  `REQUIRE_EMAIL_CONFIRMATION=true` **e** SMTP configurado): link
  `/confirmar-email?token=…` vale 24 horas, uso único, com reenvio.
  Contas de teste (`@teste.godelivery.app` / marcadas no Admin) nunca travam.
- Sem credencial configurada, **nenhum e-mail sai** e o comportamento é o
  atual: conta nasce confirmada e "esqueci a senha" responde igual para
  todo mundo (sem revelar se a conta existe).

## Estado do domínio goleva.com.br (conferido em 2026-12-16)

**O domínio ainda não está registrado**: consulta DNS retorna NXDOMAIN e
o RDAP do Registro.br retorna 404 — hoje não existe DNS, MX, SPF, DKIM nem
DMARC para `goleva.com.br`, e a SendPulse não consegue verificar o
remetente `contato@goleva.com.br` até o domínio existir e ser do dono.
(Um registro antigo de 2017 expirou em 2018; o nome aparenta estar livre,
mas disponibilidade oficial só o Registro.br confirma no registro.)

### Saída

1. **Registrar `goleva.com.br`** no Registro.br (ou provedor de preferência)
   no CPF/CNPJ do dono/empresa. Enquanto não registrar, usar remetente de
   domínio já dele (ex.: `contato@levaedelivery.com.br`, cujo SPF já
   autoriza a SendPulse) trocando só o `MAIL_FROM` — sem mudar código.
2. Com o domínio registrado, apontar o DNS para o provedor escolhido
   (ex.: Cloudflare) e publicar os registros abaixo.
3. Criar a caixa `contato@goleva.com.br` (ou redirecionamento) no provedor
   de e-mail, para receber respostas e a confirmação da SendPulse.

## Registros DNS prontos para colar (após registrar)

| Tipo | Nome | Valor |
|---|---|---|
| TXT (SPF) | `@` | `v=spf1 include:mxsspf.sendpulse.com ~all` |
| TXT (DKIM) | `sign._domainkey` | valor gerado na conta SendPulse (`v=DKIM1; k=rsa; p=…`) — nunca valor de exemplo |
| TXT (DMARC) | `_dmarc` | `v=DMARC1; p=none;` (apertar depois) |
| MX | `@` | registros do provedor da caixa `contato@` |

Se o domínio também enviar por outro provedor, o SPF é **um registro só**:
some os `include:` no mesmo TXT, nunca crie dois SPF.

## O que o dono precisa fazer (uma vez)

1. Registrar `goleva.com.br` e publicar os registros acima (DKIM sai da
   conta SendPulse em **E-mail > Configurações > Configurações de domínio**).
2. Entrar em https://login.sendpulse.com/ e abrir **SMTP**; concluir
   cadastro/moderação se a SendPulse pedir.
3. Em **SMTP > Configurações > E-mails do remetente**, adicionar e
   confirmar **`contato@goleva.com.br`**.
4. Em **SMTP > Configurações > Geral**, copiar o **login SMTP** e criar a
   **senha SMTP** (não é a senha da conta SendPulse).
5. Colar **direto no ambiente da Shard** (app `godelivery-api`), nunca no
   chat/repo:

   ```
   SMTP_HOST=smtp-pulse.com
   SMTP_PORT=465
   SMTP_USER=<login SMTP da SendPulse>
   SMTP_PASS=<senha SMTP criada no passo 4>
   MAIL_FROM=contato@goleva.com.br
   MAIL_FROM_NAME=GO Delivery
   ```

6. Reiniciar a API e testar "Esqueci minha senha" com um e-mail seu.
   Funcionando, ligar `REQUIRE_EMAIL_CONFIRMATION=true` se quiser exigir
   confirmação no cadastro.

Portas oficiais: `465` SSL implícito (padrão aqui), `587`/`2525` STARTTLS
(`SMTP_PORT=587`). A senha fica só no servidor: nunca vai para o front,
log ou resposta da API (`GET /capabilities` expõe só `email: true/false`).
