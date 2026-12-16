# Ponte GO Delivery — MySQL do PDV → GO Delivery

Quando o pedido é finalizado no sistema da loja, a ponte envia os dados
para o GO Delivery e a entrega já nasce pré-preenchida. O lojista só
toca **Chamar entregador** no app (ou nem isso, com a chamada
automática ligada no perfil da loja).

---

## Para a loja (Windows) — 5 minutos

1. **Descompacte** o arquivo `go-ponte-instalador.zip` numa pasta fixa,
   por exemplo `C:\GO-Ponte`. Não deixe na pasta Downloads nem apague
   depois: a ponte roda de dentro dessa pasta.
   *(Print: pasta C:\GO-Ponte aberta, mostrando instalar.bat.)*
2. **Antes de instalar**, pegue a chave do GO: no app/painel da loja,
   **Perfil › Integração de pedidos › gerar chave**. Copie a chave —
   ela aparece uma vez só.
   *(Print: tela Integração de pedidos com o botão de gerar chave.)*
3. Dê dois cliques em **`instalar.bat`**.
   - Se o Windows mostrar um aviso azul ("O Windows protegeu o
     computador"), clique em **Mais informações › Executar assim mesmo**.
     Isso acontece porque o instalador ainda não tem assinatura digital.
   - Se faltar Python, o instalador tenta instalar sozinho; se não
     conseguir, abre o site oficial — instale marcando
     **"Add python.exe to PATH"** e rode o `instalar.bat` de novo.
4. Responda as perguntas: host/banco/usuário/senha do MySQL do sistema
   de pedidos, tabela de pedidos e a chave do GO. A senha não aparece
   na tela enquanto digita — é normal.
   *(Print: janela preta do instalador fazendo as perguntas.)*
5. O instalador testa as duas conexões. Vendo **"MySQL OK"** e
   **"GO OK"**, está pronto: a ponte já está rodando, inicia sozinha
   com o Windows e volta sozinha se cair.
6. Na área de trabalho ficam três atalhos: **Iniciar**, **Parar** e
   **Ver log**. No dia a dia você não precisa mexer em nada.

**Só pedidos novos:** por padrão, pedidos finalizados antes da
instalação não são enviados — só os que forem finalizados daqui pra
frente.

**Para desinstalar:** dois cliques em `desinstalar.bat` (remove a
tarefa e os atalhos; os arquivos da pasta ficam, apague manualmente se
quiser).

### Problemas comuns (loja)

| Sintoma | O que fazer |
|---|---|
| "Chave do GO recusada" | Gere uma chave nova em Perfil › Integração de pedidos e cole no `config.env` (linha `GO_API_KEY=`), depois use o atalho Iniciar. |
| "ERRO no MySQL" | Confira host/usuário/senha/banco no `config.env`. Se o banco fica em outro computador, o host é o IP dele. |
| Pedido finalizado não aparece no GO | Veja o atalho **Ver log**. Se não há erro, confira se o status do pedido no PDV é o mesmo de `STATUS_FINALIZADO` no `config.env`. |
| Windows bloqueou o instalador | Mais informações › Executar assim mesmo (item 3). |

---

## Para o técnico

### Como funciona

`ponte.py` roda em loop (`INTERVALO_SEGUNDOS`, padrão 30s), busca
pedidos com status finalizado na tabela configurada e faz
`POST {GO_API_URL}/integration/orders` com `x-go-api-key`, payload:

```json
{
  "external_order_id": "12345",
  "customer": {"name": "Maria", "phone": "66999998888"},
  "address": {"street": "Av. Porto Alegre", "number": "1546",
              "district": "Centro", "city": "Sorriso", "state": "MT"},
  "total_cents": 5990, "invoice_number": "789", "notes": "Sem cebola"
}
```

- **Não duplica:** enviados ficam em `enviados.json` local e o GO é
  idempotente por `external_order_id` (reenvio = `duplicate: true`).
- **Somente leitura no PDV por padrão.** `MARCA_NO_BANCO=sim` ativa
  `UPDATE ... SET go_enviado = 1` (a coluna precisa existir). O
  usuário MySQL da ponte pode ser só `SELECT` no modo padrão —
  recomendado.
- **Primeira execução:** marca os finalizados existentes como vistos
  sem enviar (`ENVIAR_ANTIGOS=sim` muda isso).
- **Log:** `ponte.log` com rotação (1 MB × 3). Erros de rede/MySQL
  são logados e o próximo ciclo tenta de novo; chave recusada
  (401/403) para o ciclo com erro claro.
- **Teste sem enviar:** `python ponte.py --test` (MySQL + chave do GO).
  Um ciclo só: `python ponte.py --once`.

### Mapeamento de colunas (`config.env`)

Os nomes variam por PDV — ajuste as linhas `COL_*` aos nomes reais da
tabela. Deixe vazio o que não existir. Endereço em coluna única:
preencha `COL_ENDERECO_COMPLETO` e esvazie `COL_RUA`. Valor já em
centavos: `TOTAL_EM_CENTAVOS=sim`. Status finalizado com outro nome
ou vários valores: `STATUS_FINALIZADO=finalizado,concluido`.

Exemplo de conferência no MySQL:

```sql
SHOW COLUMNS FROM pedidos;
SELECT DISTINCT status FROM pedidos;
```

### Windows / Linux

- Windows: `instalar.bat` → tarefa agendada **"GO Delivery Ponte"**
  (inicia no logon, reinicia a cada 1 min se cair, sem limite de
  tempo). Gerenciar: `schtasks /Query /TN "GO Delivery Ponte"`.
- Linux: `./instalar.sh` cria serviço systemd do usuário
  (`go-ponte.service`, `Restart=always`).

### Segurança

- `config.env` contém senha do MySQL e chave do GO: não compartilhe,
  não suba para nuvem pública. Restrinja a pasta ao usuário da loja.
- Chave vazou? Revogue/rotacione em Perfil › Integração de pedidos e
  atualize o `config.env`.
- O instalador não tem assinatura digital (o SmartScreen pode avisar)
  e depende de Python 3 + PyMySQL na máquina da loja — o instalador
  providencia os dois quando possível.
