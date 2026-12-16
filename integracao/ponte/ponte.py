#!/usr/bin/env python3
"""Ponte MySQL (PDV do lojista) -> GO Delivery.

Le pedidos finalizados do MySQL do sistema de pedidos e envia para
POST /integration/orders do GO Delivery, que cria a entrega
pre-preenchida para o lojista so tocar "Chamar entregador".

Seguranca/nao-duplicacao:
- Por padrao NAO escreve no banco do PDV: controla os enviados em
  enviados.json local. (MARCA_NO_BANCO=sim ativa a coluna de marca.)
- O GO tambem e idempotente por external_order_id: reenvio devolve
  duplicate=true e nunca cria duas entregas.
- Na primeira execucao, pedidos antigos ja finalizados NAO sao
  enviados (so os novos), salvo ENVIAR_ANTIGOS=sim no config.env.

Uso:
  python ponte.py --configurar  assistente de configuracao UNICA: detecta
                                sozinho a tabela de pedidos/cupons, mostra
                                um cupom de exemplo e grava o config.env
  python ponte.py            roda em loop (intervalo do config)
  python ponte.py --once     um ciclo e sai
  python ponte.py --test     testa MySQL e GO, sem enviar nada

Configura uma vez so: o config.env fica salvo na pasta, atualizar a
ponte nao apaga a configuracao e ela se recupera sozinha (reconecta a
cada ciclo, retoma sem duplicar).
"""
import getpass
import json
import logging
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from decimal import Decimal, InvalidOperation
from logging.handlers import RotatingFileHandler

HERE = os.path.dirname(os.path.abspath(__file__))
IDENT = re.compile(r"^[A-Za-z0-9_]+$")

log = logging.getLogger("ponte")


def setup_log():
    log.setLevel(logging.INFO)
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(message)s", "%Y-%m-%d %H:%M:%S")
    fh = RotatingFileHandler(os.path.join(HERE, "ponte.log"), maxBytes=1_000_000,
                             backupCount=3, encoding="utf-8")
    fh.setFormatter(fmt)
    log.addHandler(fh)
    ch = logging.StreamHandler()
    ch.setFormatter(fmt)
    log.addHandler(ch)


def load_config():
    cfg = {}
    path = os.path.join(HERE, "config.env")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    cfg[k.strip()] = v.strip()
    for k, v in os.environ.items():
        if k.startswith(("MYSQL_", "GO_", "COL_", "STATUS_", "MARCA_", "ENVIAR_", "INTERVALO_", "LIMITE_", "TOTAL_", "CUPOM_", "ITENS_", "CLIENTE_")):
            cfg[k] = v
    return cfg


def sim(cfg, key, padrao="nao"):
    return cfg.get(key, padrao).strip().lower() in ("sim", "s", "true", "1", "yes")


def ident(nome, campo):
    if not IDENT.match(nome or ""):
        raise ValueError(f"Nome invalido em {campo}: {nome!r} (use so letras, numeros e _)")
    return nome


# --- estado local (enviados) -------------------------------------------------
def load_state():
    path = os.path.join(HERE, "enviados.json")
    if os.path.exists(path):
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            log.warning("enviados.json ilegivel; comecando estado novo (GO nao duplica).")
    return {"baseline_feita": False, "enviados": []}


def save_state(state):
    tmp = os.path.join(HERE, "enviados.json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f)
    os.replace(tmp, os.path.join(HERE, "enviados.json"))


# --- MySQL -------------------------------------------------------------------
def connect_mysql(cfg):
    import pymysql
    return pymysql.connect(
        host=cfg["MYSQL_HOST"], port=int(cfg.get("MYSQL_PORT", "3306")),
        user=cfg["MYSQL_USER"], password=cfg.get("MYSQL_PASSWORD", ""),
        database=cfg["MYSQL_DATABASE"], connect_timeout=10, read_timeout=30,
        cursorclass=pymysql.cursors.DictCursor, autocommit=True)


def colunas(cfg):
    """Mapeamento campo GO -> coluna do PDV (configuravel)."""
    return {
        "id": cfg.get("COL_ID", "id"),
        "customer_name": cfg.get("COL_CLIENTE_NOME", "cliente_nome"),
        "customer_phone": cfg.get("COL_CLIENTE_TELEFONE", "cliente_telefone"),
        "street": cfg.get("COL_RUA", "rua"),
        "number": cfg.get("COL_NUMERO", "numero"),
        "district": cfg.get("COL_BAIRRO", "bairro"),
        "city": cfg.get("COL_CIDADE", "cidade"),
        "state": cfg.get("COL_UF", "uf"),
        "zip_code": cfg.get("COL_CEP", ""),
        "customer_id": cfg.get("COL_CLIENTE_ID", ""),
        "complement": cfg.get("COL_COMPLEMENTO", ""),
        "reference": cfg.get("COL_REFERENCIA", ""),
        "address_full": cfg.get("COL_ENDERECO_COMPLETO", ""),
        "total": cfg.get("COL_VALOR_TOTAL", "valor_total"),
        "invoice_number": cfg.get("COL_NUMERO_NOTA", ""),
        "invoice_key": cfg.get("COL_CHAVE_NOTA", ""),
        "notes": cfg.get("COL_OBSERVACAO", ""),
        "items_summary": cfg.get("COL_ITENS_RESUMO", ""),
    }


# Campos do cliente/entrega que podem vir do pedido OU da tabela de
# clientes ligada a ele (todo pedido puxa as informacoes do SEU cliente).
CAMPOS_CLIENTE = ["customer_name", "customer_phone", "street", "number",
                  "district", "city", "state", "zip_code", "complement",
                  "reference", "address_full"]


def cliente_colunas(cfg):
    """Mapeamento campo GO -> coluna da tabela de clientes do PDV."""
    return {
        "customer_name": cfg.get("CLIENTE_COL_NOME", ""),
        "customer_phone": cfg.get("CLIENTE_COL_TELEFONE", ""),
        "street": cfg.get("CLIENTE_COL_RUA", ""),
        "number": cfg.get("CLIENTE_COL_NUMERO", ""),
        "district": cfg.get("CLIENTE_COL_BAIRRO", ""),
        "city": cfg.get("CLIENTE_COL_CIDADE", ""),
        "state": cfg.get("CLIENTE_COL_UF", ""),
        "zip_code": cfg.get("CLIENTE_COL_CEP", ""),
        "complement": cfg.get("CLIENTE_COL_COMPLEMENTO", ""),
        "reference": cfg.get("CLIENTE_COL_REFERENCIA", ""),
        "address_full": cfg.get("CLIENTE_COL_ENDERECO_COMPLETO", ""),
    }


def buscar_pedidos(cfg, conn):
    tabela = ident(cfg.get("MYSQL_ORDERS_TABLE", "pedidos"), "MYSQL_ORDERS_TABLE")
    cols = colunas(cfg)
    # Cliente em tabela propria: o pedido guarda so o id do cliente e
    # nome/telefone/endereco vem dela, cliente a cliente (JOIN por pedido).
    cliente_tabela = cfg.get("CLIENTE_TABELA", "")
    ccols = cliente_colunas(cfg) if cliente_tabela else {}
    if cliente_tabela:
        # Com cliente em tabela propria, coluna do pedido so entra se foi
        # mapeada de verdade (padrao antigo apontaria para coluna que o
        # pedido nao tem e quebraria a consulta de todos os pedidos).
        explicitas = {"customer_name": "COL_CLIENTE_NOME", "customer_phone": "COL_CLIENTE_TELEFONE",
                      "street": "COL_RUA", "number": "COL_NUMERO", "district": "COL_BAIRRO",
                      "city": "COL_CIDADE", "state": "COL_UF", "zip_code": "COL_CEP",
                      "complement": "COL_COMPLEMENTO", "reference": "COL_REFERENCIA",
                      "address_full": "COL_ENDERECO_COMPLETO"}
        for campo, chave in explicitas.items():
            cols[campo] = cfg.get(chave, "")
    select = []
    for campo, coluna in cols.items():
        if campo == "customer_id":
            continue
        exprs = []
        if coluna:
            exprs.append(f"NULLIF(p.`{ident(coluna, 'COL_*')}`, '')")
        if campo in CAMPOS_CLIENTE and ccols.get(campo):
            exprs.append(f"cl.`{ident(ccols[campo], 'CLIENTE_COL_*')}`")
        if len(exprs) > 1:
            # Endereco de entrega do pedido tem prioridade; o cadastro
            # do cliente completa o que faltar, sem misturar clientes.
            select.append(f"COALESCE({', '.join(exprs)}) AS {campo}")
        elif exprs:
            select.append(f"{exprs[0]} AS {campo}")
    join = ""
    if cliente_tabela and cols.get("customer_id"):
        join += (f" LEFT JOIN `{ident(cliente_tabela, 'CLIENTE_TABELA')}` cl"
                 f" ON cl.`{ident(cfg.get('CLIENTE_COL_ID', 'id'), 'CLIENTE_COL_ID')}`"
                 f" = p.`{ident(cols['customer_id'], 'COL_CLIENTE_ID')}`")
    # Cupom fiscal em tabela propria ligada ao pedido (detectado no
    # assistente): numero/chave do cupom vem dela e tem prioridade.
    cupom_tabela = cfg.get("CUPOM_TABELA", "")
    if cupom_tabela:
        join += (f" LEFT JOIN `{ident(cupom_tabela, 'CUPOM_TABELA')}` c"
                f" ON c.`{ident(cfg.get('CUPOM_COL_PEDIDO', 'pedido_id'), 'CUPOM_COL_PEDIDO')}`"
                f" = p.`{ident(cols['id'], 'COL_ID')}`")
        if cfg.get("CUPOM_COL_NUMERO"):
            select.append(f"c.`{ident(cfg['CUPOM_COL_NUMERO'], 'CUPOM_COL_NUMERO')}` AS cupom_numero")
        if cfg.get("CUPOM_COL_CHAVE"):
            select.append(f"c.`{ident(cfg['CUPOM_COL_CHAVE'], 'CUPOM_COL_CHAVE')}` AS cupom_chave")
        if cfg.get("CUPOM_COL_ITENS") and not cols.get("items_summary"):
            select.append(f"c.`{ident(cfg['CUPOM_COL_ITENS'], 'CUPOM_COL_ITENS')}` AS items_summary")
    # Itens em tabela propria: resumo "2x Pizza; 1x Refri" para o GO.
    itens_tabela = cfg.get("ITENS_TABELA", "")
    if itens_tabela and not cols.get("items_summary") and not cfg.get("CUPOM_COL_ITENS"):
        qtd = cfg.get("ITENS_COL_QTD", "")
        expr = (f"CONCAT(COALESCE(i.`{ident(qtd, 'ITENS_COL_QTD')}`, 1), 'x ', "
                f"i.`{ident(cfg.get('ITENS_COL_NOME', 'descricao'), 'ITENS_COL_NOME')}`)") if qtd else                f"i.`{ident(cfg.get('ITENS_COL_NOME', 'descricao'), 'ITENS_COL_NOME')}`"
        select.append(
            f"(SELECT GROUP_CONCAT({expr} SEPARATOR '; ') FROM `{ident(itens_tabela, 'ITENS_TABELA')}` i"
            f" WHERE i.`{ident(cfg.get('ITENS_COL_PEDIDO', 'pedido_id'), 'ITENS_COL_PEDIDO')}`"
            f" = p.`{ident(cols['id'], 'COL_ID')}`) AS items_summary")
    sql = f"SELECT {', '.join(select)} FROM `{tabela}` p{join}"
    where, params = [], []
    col_status = cfg.get("COL_STATUS", "status")
    valores = [v.strip() for v in cfg.get("STATUS_FINALIZADO", "finalizado").split(",") if v.strip()]
    if col_status and valores:
        where.append(f"p.`{ident(col_status, 'COL_STATUS')}` IN ({', '.join(['%s'] * len(valores))})")
        params += valores
    if sim(cfg, "MARCA_NO_BANCO"):
        where.append(f"COALESCE(p.`{ident(cfg.get('COL_ENVIADO', 'go_enviado'), 'COL_ENVIADO')}`, 0) = 0")
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += f" ORDER BY p.`{ident(cols['id'], 'COL_ID')}` LIMIT {int(cfg.get('LIMITE_POR_CICLO', '50'))}"
    with conn.cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchall()


def marcar_no_banco(cfg, conn, pedido_id):
    tabela = ident(cfg.get("MYSQL_ORDERS_TABLE", "pedidos"), "MYSQL_ORDERS_TABLE")
    with conn.cursor() as cur:
        cur.execute(
            f"UPDATE `{tabela}` SET `{ident(cfg.get('COL_ENVIADO', 'go_enviado'), 'COL_ENVIADO')}` = 1 "
            f"WHERE `{ident(colunas(cfg)['id'], 'COL_ID')}` = %s", (pedido_id,))


# --- GO Delivery -------------------------------------------------------------
def total_cents(cfg, valor):
    if valor is None:
        return None
    try:
        d = Decimal(str(valor))
    except InvalidOperation:
        return None
    if sim(cfg, "TOTAL_EM_CENTAVOS"):
        return int(d)
    return int((d * 100).to_integral_value())


def payload(cfg, p):
    rua = p.get("street") or p.get("address_full") or ""
    body = {
        "external_order_id": str(p["id"]),
        "customer": {"name": p.get("customer_name") or "", "phone": str(p.get("customer_phone") or "")},
        "address": {
            "street": rua, "number": str(p.get("number") or ""),
            "district": p.get("district") or "", "city": p.get("city") or "",
            "state": p.get("state") or "", "complement": p.get("complement") or "",
            "reference": p.get("reference") or "",

        },
        "total_cents": total_cents(cfg, p.get("total")),
        # Numero do cupom fiscal/comprovante (tabela de cupom tem prioridade).
        "invoice_number": str(p.get("cupom_numero") or p["invoice_number"]) if (p.get("cupom_numero") or p.get("invoice_number")) else None,
        "invoice_key": p.get("cupom_chave") or p.get("invoice_key") or None,
        "items_summary": (str(p["items_summary"])[:500] if p.get("items_summary") else None),
        "notes": p.get("notes") or None,
    }
    cep = re.sub(r"\D", "", str(p.get("zip_code") or ""))
    if cep:
        body["address"]["zip_code"] = cep
    return {k: v for k, v in body.items() if v is not None}


def faltando_entrega(p):
    """Dados de entrega que faltam neste pedido (ex.: retirada no balcao).
    O pedido ainda vai ao GO e fica aguardando na tela do lojista com o
    motivo; a ponte nunca inventa endereco nem trava os outros pedidos."""
    faltam = []
    if not str(p.get("customer_name") or "").strip():
        faltam.append("nome do cliente")
    if len(re.sub(r"\D", "", str(p.get("customer_phone") or ""))) < 10:
        faltam.append("telefone do cliente")
    if not str(p.get("street") or p.get("address_full") or "").strip():
        faltam.append("endereco de entrega")
    if not str(p.get("district") or "").strip():
        faltam.append("bairro")
    return faltam


def go_request(cfg, method, path, body=None):
    url = cfg["GO_API_URL"].rstrip("/") + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "Content-Type": "application/json", "x-go-api-key": cfg["GO_API_KEY"]})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode() or "{}")
        except Exception:
            return e.code, {}


# --- ciclo -------------------------------------------------------------------
def ciclo(cfg, state):
    conn = connect_mysql(cfg)
    try:
        pedidos = buscar_pedidos(cfg, conn)
        enviados = set(state["enviados"])
        novos = [p for p in pedidos if str(p["id"]) not in enviados]

        if not state["baseline_feita"] and not sim(cfg, "ENVIAR_ANTIGOS"):
            # Primeira vez: nao inunda o GO com pedidos velhos.
            state["enviados"] = sorted(enviados | {str(p["id"]) for p in pedidos})
            state["baseline_feita"] = True
            save_state(state)
            log.info("Primeira execucao: %d pedido(s) antigo(s) ignorado(s); "
                     "so pedidos novos serao enviados.", len(pedidos))
            return 0
        state["baseline_feita"] = True

        ok = 0
        for p in novos:
            pid = str(p["id"])
            faltam = faltando_entrega(p)
            if faltam:
                log.info("Pedido %s sem %s (retirada no balcao?): vai ao GO e fica "
                         "aguardando na tela do lojista para completar/descartar.",
                         pid, ", ".join(faltam))
            status, resp = go_request(cfg, "POST", "/integration/orders", payload(cfg, p))
            if status in (200, 201):
                log.info("Pedido %s enviado ao GO (status %s%s).", pid, status,
                         ", ja existia" if resp.get("duplicate") else "")
                state["enviados"].append(pid)
                save_state(state)
                if sim(cfg, "MARCA_NO_BANCO"):
                    marcar_no_banco(cfg, conn, p["id"])
                ok += 1
            elif status in (401, 403):
                log.error("Chave do GO recusada (HTTP %s). Confira GO_API_KEY no config.env "
                          "(Perfil > Integracao de pedidos). Parando este ciclo.", status)
                break
            else:
                log.warning("Pedido %s nao enviado (HTTP %s): %s. Tentara de novo no proximo ciclo.",
                            pid, status, str(resp)[:200])
        save_state(state)
        return ok
    finally:
        conn.close()


# --- assistente de configuracao unica (detecta tabela/cupom) -----------------
def _norm(nome):
    """minusculas, sem acento, separadores viram _ (p/ comparar nomes)."""
    txt = unicodedata.normalize("NFKD", str(nome or ""))
    txt = "".join(c for c in txt if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", "_", txt).strip("_")


# campo GO -> (chave no config, sinonimos provaveis de coluna no PDV)
SINONIMOS = [
    ("id", "COL_ID", ["id", "codigo", "cod", "pedido_id", "id_pedido", "numero_pedido", "num_pedido", "venda_id", "id_venda"]),
    ("customer_name", "COL_CLIENTE_NOME", ["cliente_nome", "nome_cliente", "cliente", "nome", "consumidor", "destinatario", "nome_destinatario", "razao_social"]),
    ("customer_phone", "COL_CLIENTE_TELEFONE", ["cliente_telefone", "telefone_cliente", "telefone", "celular", "whatsapp", "whatsapp_cliente", "telefone_entrega", "fone", "contato"]),
    ("customer_id", "COL_CLIENTE_ID", ["cliente_id", "id_cliente", "cod_cliente", "codigo_cliente", "consumidor_id", "id_consumidor"]),
    ("street", "COL_RUA", ["rua", "logradouro", "endereco_rua", "rua_entrega", "endereco_entrega_rua", "logradouro_entrega", "rua_cliente"]),
    ("number", "COL_NUMERO", ["numero", "num", "numero_endereco", "num_endereco", "numero_casa", "numero_entrega", "numero_cliente", "nro"]),
    ("district", "COL_BAIRRO", ["bairro", "bairro_entrega", "bairro_cliente", "distrito"]),
    ("city", "COL_CIDADE", ["cidade", "municipio", "cidade_entrega", "cidade_cliente"]),
    ("state", "COL_UF", ["uf", "estado", "uf_entrega", "estado_entrega", "estado_cliente"]),
    ("zip_code", "COL_CEP", ["cep", "cep_entrega", "cep_cliente", "codigo_postal"]),
    ("complement", "COL_COMPLEMENTO", ["complemento", "complemento_entrega", "complemento_cliente", "compl"]),
    ("reference", "COL_REFERENCIA", ["referencia", "referencia_entrega", "ponto_referencia", "ref"]),
    ("address_full", "COL_ENDERECO_COMPLETO", ["endereco_completo", "endereco_entrega", "endereco", "entrega_endereco"]),
    ("total", "COL_VALOR_TOTAL", ["valor_total", "total", "vl_total", "valor", "total_pedido", "valor_pedido", "total_venda", "preco_total"]),
    ("invoice_number", "COL_NUMERO_NOTA", ["numero_cupom", "num_cupom", "cupom", "numero_nota", "num_nota", "nota", "nfce", "nfe", "numero_fiscal", "coo", "numero_comprovante"]),
    ("invoice_key", "COL_CHAVE_NOTA", ["chave_cupom", "chave_nota", "chave_acesso", "chave_nfce", "chave_nfe", "chave"]),
    ("items_summary", "COL_ITENS_RESUMO", ["itens", "resumo_itens", "descricao_itens", "produtos", "resumo"]),
    ("notes", "COL_OBSERVACAO", ["observacao", "obs", "observacoes", "anotacao"]),
    ("status", "COL_STATUS", ["status", "situacao", "estado_pedido", "status_pedido", "situacao_pedido"]),
]
PESOS = {"id": 3, "customer_name": 3, "customer_phone": 2, "street": 2, "address_full": 2,
         "customer_id": 3, "zip_code": 1,
         "total": 3, "status": 2, "invoice_number": 3, "district": 1, "city": 1, "number": 1}
NOME_TABELA_BOA = ["cupom", "pedido", "venda", "nota", "fiscal", "entrega", "delivery", "order", "sale", "nfce", "nfe"]
STATUS_FINAL = ["finaliz", "conclu", "entreg", "pago", "emitid", "fechad", "complet", "pronto", "faturad"]


def sugerir_mapeamento(colunas_tabela):
    """colunas_tabela: lista de nomes reais. Devolve campo -> coluna real."""
    por_norm = {}
    for c in colunas_tabela:
        por_norm.setdefault(_norm(c), c)
    mapa, usadas = {}, set()
    for campo, _chave, sinonimos in SINONIMOS:
        for sin in sinonimos:
            real = por_norm.get(sin)
            if real and real not in usadas:
                mapa[campo] = real
                usadas.add(real)
                break
    # endereco completo dispensa rua; rua dispensa endereco completo
    if "street" in mapa and "address_full" in mapa:
        del mapa["address_full"]
    return mapa


def pontuar_tabela(nome, mapa):
    pontos = sum(PESOS.get(campo, 0) for campo in mapa)
    n = _norm(nome)
    if any(p in n for p in NOME_TABELA_BOA):
        pontos += 4
    if "item" in n or "iten" in n or "produto" in n:
        pontos -= 6  # tabela de itens nao e a tabela do cupom/pedido
    return pontos


def detectar_candidatos(schema):
    """schema: {tabela: [colunas]}. Devolve [(pontos, tabela, mapa)] ordenado."""
    candidatos = []
    for tabela, colunas_tabela in schema.items():
        mapa = sugerir_mapeamento(colunas_tabela)
        # sem id e valor nao da para montar a entrega; cliente/endereco
        # podem vir da tabela de clientes ligada pelo id do cliente
        if not all(k in mapa for k in ("id", "total")):
            continue
        cliente = detectar_tabela_cliente(schema, tabela, mapa)
        if "customer_name" not in mapa and not cliente:
            continue
        if "street" not in mapa and "address_full" not in mapa and not cliente:
            continue
        candidatos.append((pontuar_tabela(tabela, mapa), tabela, mapa))
    return sorted(candidatos, key=lambda x: -x[0])


def detectar_tabela_cliente(schema, tabela_pedido, mapa_pedido):
    """Clientes em tabela propria: pedido guarda so o id do cliente e
    nome/telefone/endereco de entrega vem dela, um cliente por pedido."""
    ref = mapa_pedido.get("customer_id")
    if not ref:
        return None
    for tabela, colunas_tabela in schema.items():
        if tabela == tabela_pedido:
            continue
        n = _norm(tabela)
        if not any(p in n for p in ("cliente", "customer", "consumidor", "destinatario", "cadastro")):
            continue
        por_norm = {_norm(c): c for c in colunas_tabela}
        pk = next((por_norm[s] for s in ("id", "codigo", "cod", "cliente_id", "id_cliente")
                   if s in por_norm), None)
        mapa = sugerir_mapeamento(colunas_tabela)
        campos = {campo: mapa[campo] for campo in CAMPOS_CLIENTE if campo in mapa}
        if pk and ("customer_name" in campos or "street" in campos or "address_full" in campos):
            return {"tabela": tabela, "col_id": pk, "col_pedido": ref, "colunas": campos}
    return None


def detectar_tabela_cupom(schema, tabela_pedido):
    """Cupom fiscal em tabela propria ligada ao pedido. Devolve dict ou None."""
    for tabela, colunas_tabela in schema.items():
        if tabela == tabela_pedido:
            continue
        n = _norm(tabela)
        if not any(p in n for p in ("cupom", "cupon", "nota", "fiscal", "nfce", "nfe", "comprovante")):
            continue
        mapa = sugerir_mapeamento(colunas_tabela)
        por_norm = {_norm(c): c for c in colunas_tabela}
        ref = next((por_norm[s] for s in ("pedido_id", "id_pedido", "venda_id", "id_venda",
                                          "pedido", "venda", "order_id") if s in por_norm), None)
        numero = mapa.get("invoice_number") or por_norm.get("numero")
        if ref and numero:
            return {"tabela": tabela, "col_pedido": ref, "col_numero": numero,
                    "col_chave": mapa.get("invoice_key", ""),
                    "col_itens": mapa.get("items_summary", "")}
    return None


def detectar_tabela_itens(schema, tabela_pedido):
    for tabela, colunas_tabela in schema.items():
        if tabela == tabela_pedido:
            continue
        n = _norm(tabela)
        if "item" not in n and "iten" not in n and "produto" not in n:
            continue
        por_norm = {_norm(c): c for c in colunas_tabela}
        ref = next((por_norm[s] for s in ("pedido_id", "id_pedido", "venda_id", "id_venda",
                                          "pedido", "venda", "order_id", "cupom_id") if s in por_norm), None)
        nome = next((por_norm[s] for s in ("descricao", "nome", "produto", "item", "descricao_item",
                                           "nome_produto") if s in por_norm), None)
        if ref and nome:
            qtd = next((por_norm[s] for s in ("quantidade", "qtd", "qtde", "quant") if s in por_norm), "")
            return {"tabela": tabela, "col_pedido": ref, "col_nome": nome, "col_qtd": qtd}
    return None


def ler_schema(conn, banco):
    with conn.cursor() as cur:
        cur.execute(
            "SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS "
            "WHERE TABLE_SCHEMA = %s ORDER BY TABLE_NAME, ORDINAL_POSITION", (banco,))
        schema = {}
        for linha in cur.fetchall():
            schema.setdefault(linha["t"], []).append(linha["c"])
        return schema


def valores_status(conn, tabela, coluna):
    with conn.cursor() as cur:
        cur.execute(f"SELECT DISTINCT `{ident(coluna, 'COL_STATUS')}` AS v FROM `{ident(tabela, 'tabela')}` LIMIT 50")
        return [str(l["v"]) for l in cur.fetchall() if l["v"] is not None]


def status_finalizados(valores):
    return [v for v in valores if any(p in _norm(v) for p in STATUS_FINAL)]


def cupom_exemplo(conn, tabela, mapa, finais, cliente=None):
    """Um cupom/pedido real de exemplo para o lojista confirmar o
    mapeamento (em operacao, TODO pedido puxa os dados do seu cliente)."""
    select = []
    for campo, col in mapa.items():
        exprs = [f"NULLIF(p.`{ident(col, 'coluna')}`, '')"]
        if cliente and campo in cliente["colunas"]:
            exprs.append(f"cl.`{ident(cliente['colunas'][campo], 'CLIENTE_COL_*')}`")
        select.append(f"COALESCE({', '.join(exprs)}) AS {campo}" if len(exprs) > 1
                      else f"p.`{ident(col, 'coluna')}` AS {campo}")
    if cliente:
        for campo, col in cliente["colunas"].items():
            if campo not in mapa:
                select.append(f"cl.`{ident(col, 'CLIENTE_COL_*')}` AS {campo}")
    sql = f"SELECT {', '.join(select)} FROM `{ident(tabela, 'tabela')}` p"
    if cliente:
        sql += (f" LEFT JOIN `{ident(cliente['tabela'], 'CLIENTE_TABELA')}` cl"
                f" ON cl.`{ident(cliente['col_id'], 'CLIENTE_COL_ID')}`"
                f" = p.`{ident(cliente['col_pedido'], 'COL_CLIENTE_ID')}`")
    params = []
    if finais and "status" in mapa:
        sql += f" WHERE p.`{ident(mapa['status'], 'COL_STATUS')}` IN ({', '.join(['%s'] * len(finais))})"
        params = finais
    sql += f" ORDER BY p.`{ident(mapa['id'], 'COL_ID')}` DESC LIMIT 1"
    with conn.cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchone()


def mostrar_exemplo(ex, cupom=None):
    if not ex:
        print("  (tabela vazia por enquanto: nenhum cupom de exemplo para mostrar)")
        return
    print("  ----------------------------------------")
    numero = (cupom or {}).get("numero") or ex.get("invoice_number") or ex.get("id")
    print(f"  Cupom/pedido: {numero}")
    print(f"  Cliente:      {ex.get('customer_name') or '-'}")
    if ex.get("customer_phone"):
        print(f"  Telefone:     {ex['customer_phone']}")
    endereco = ex.get("address_full") or ", ".join(
        str(x) for x in [ex.get("street"), ex.get("number"), ex.get("complement"),
                         ex.get("district"), ex.get("city"), ex.get("state"),
                         f"CEP {ex['zip_code']}" if ex.get("zip_code") else None] if x)
    print(f"  Entrega:      {endereco or '-'}")
    print(f"  Valor:        {ex.get('total')}")
    if ex.get("items_summary"):
        print(f"  Itens:        {str(ex['items_summary'])[:120]}")
    if ex.get("status") is not None:
        print(f"  Situacao:     {ex['status']}")
    print("  ----------------------------------------")


def gravar_config(valores):
    """Atualiza o config.env preservando o resto (configurar uma vez so:
    atualizar a ponte nunca apaga o que ja estava configurado)."""
    path = os.path.join(HERE, "config.env")
    linhas = []
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            linhas = f.read().splitlines()
    elif os.path.exists(os.path.join(HERE, "config.example")):
        with open(os.path.join(HERE, "config.example"), encoding="utf-8") as f:
            linhas = f.read().splitlines()
    restantes = dict(valores)
    novas = []
    for linha in linhas:
        m = re.match(r"^([A-Z_]+)=", linha)
        if m and m.group(1) in restantes:
            novas.append(f"{m.group(1)}={restantes.pop(m.group(1))}")
        else:
            novas.append(linha)
    for k, v in restantes.items():
        novas.append(f"{k}={v}")
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write("\n".join(novas) + "\n")
    os.replace(tmp, path)


def _perguntar(rotulo, padrao=""):
    sufixo = f" [{padrao}]" if padrao else ""
    resposta = input(f"{rotulo}{sufixo}: ").strip()
    return resposta or padrao


def configurar(cfg_atual):
    print("=== Configurar a ponte GO Delivery (uma vez so) ===")
    print("Depois disso ela roda sozinha: nao precisa configurar de novo,")
    print("nem a cada pedido, nem quando atualizar a ponte.\n")
    cfg = dict(cfg_atual)
    cfg["MYSQL_HOST"] = _perguntar("Host do MySQL", cfg.get("MYSQL_HOST", "localhost"))
    cfg["MYSQL_PORT"] = _perguntar("Porta", cfg.get("MYSQL_PORT", "3306"))
    cfg["MYSQL_DATABASE"] = _perguntar("Nome do banco de dados", cfg.get("MYSQL_DATABASE", ""))
    cfg["MYSQL_USER"] = _perguntar("Usuario do MySQL", cfg.get("MYSQL_USER", ""))
    senha = getpass.getpass("Senha do MySQL (nao aparece na tela): ")
    if senha:
        cfg["MYSQL_PASSWORD"] = senha
    print("\nChave do GO: no app, Perfil > Integracao de pedidos > gerar chave.")
    chave = _perguntar("Cole a chave do GO Delivery", cfg.get("GO_API_KEY", ""))
    if chave:
        cfg["GO_API_KEY"] = chave
    cfg.setdefault("GO_API_URL", "https://godelivery-api.shardweb.app")

    print("\nConectando e procurando a tabela de pedidos/cupons...")
    try:
        conn = connect_mysql(cfg)
    except Exception as e:
        print(f"ERRO no MySQL: {e}")
        print("Confira host, porta, usuario, senha e banco e rode de novo.")
        return 1
    try:
        schema = ler_schema(conn, cfg["MYSQL_DATABASE"])
        candidatos = detectar_candidatos(schema)
        escolhido = None
        for _pontos, tabela, mapa in candidatos[:5]:
            finais = []
            if "status" in mapa:
                finais = status_finalizados(valores_status(conn, tabela, mapa["status"]))
            cupom = detectar_tabela_cupom(schema, tabela)
            cliente = detectar_tabela_cliente(schema, tabela, mapa)
            ex = cupom_exemplo(conn, tabela, mapa, finais, cliente)
            numero_cupom = None
            if cupom and ex:
                with conn.cursor() as cur:
                    cur.execute(
                        f"SELECT `{ident(cupom['col_numero'], 'CUPOM_COL_NUMERO')}` AS n "
                        f"FROM `{ident(cupom['tabela'], 'CUPOM_TABELA')}` "
                        f"WHERE `{ident(cupom['col_pedido'], 'CUPOM_COL_PEDIDO')}` = %s LIMIT 1",
                        (ex["id"],))
                    linha = cur.fetchone()
                    numero_cupom = linha["n"] if linha else None
            print(f"\nEncontrei a tabela '{tabela}'. Um cupom/pedido dela:")
            mostrar_exemplo(ex, {"numero": numero_cupom} if numero_cupom else None)
            if cupom:
                print(f"  (numero do cupom fiscal vem da tabela '{cupom['tabela']}', ligada ao pedido)")
            if cliente:
                print(f"  (nome/telefone/endereco de cada cliente vem da tabela '{cliente['tabela']}')")
            r = input("E esse o cupom/pedido da sua loja? (s/N) ").strip().lower()
            if r in ("s", "sim"):
                escolhido = (tabela, mapa, finais, cupom, cliente)
                break
        if not escolhido:
            print("\nNao reconheci sozinho. Me diga o nome da tabela de pedidos/cupons")
            print("(quem instalou o sistema da loja sabe; ex.: pedidos, vendas, cupons).")
            tabela = _perguntar("Tabela de pedidos/cupons", cfg.get("MYSQL_ORDERS_TABLE", ""))
            if tabela not in schema:
                print(f"Tabela '{tabela}' nao existe nesse banco. Tabelas: {', '.join(sorted(schema)[:30])}")
                return 1
            mapa = sugerir_mapeamento(schema[tabela])
            finais = status_finalizados(valores_status(conn, tabela, mapa["status"])) if "status" in mapa else []
            cliente = detectar_tabela_cliente(schema, tabela, mapa)
            mostrar_exemplo(cupom_exemplo(conn, tabela, mapa, finais, cliente))
            r = input("E esse o cupom/pedido da sua loja? (s/N) ").strip().lower()
            if r not in ("s", "sim"):
                print("Configuracao cancelada, nada foi gravado.")
                return 1
            escolhido = (tabela, mapa, finais, detectar_tabela_cupom(schema, tabela), cliente)
        tabela, mapa, finais, cupom, cliente = escolhido
        if "status" in mapa and not finais:
            valores = valores_status(conn, tabela, mapa["status"])[:10]
            print("\nSituacoes que aparecem nos pedidos:", ", ".join(valores) or "(nenhuma)")
            escolha = _perguntar("Qual significa pedido finalizado/cupom emitido? (Enter = todos)", "")
            finais = [v.strip() for v in escolha.split(",") if v.strip()]
        itens = detectar_tabela_itens(schema, tabela)
    finally:
        conn.close()

    valores = {
        "MYSQL_HOST": cfg["MYSQL_HOST"], "MYSQL_PORT": cfg["MYSQL_PORT"],
        "MYSQL_DATABASE": cfg["MYSQL_DATABASE"], "MYSQL_USER": cfg["MYSQL_USER"],
        "MYSQL_PASSWORD": cfg.get("MYSQL_PASSWORD", ""),
        "MYSQL_ORDERS_TABLE": tabela,
        "GO_API_URL": cfg["GO_API_URL"], "GO_API_KEY": cfg.get("GO_API_KEY", ""),
        "STATUS_FINALIZADO": ",".join(finais),
    }
    chave_por_campo = {campo: chave for campo, chave, _s in SINONIMOS}
    for campo, coluna in mapa.items():
        valores[chave_por_campo[campo]] = coluna
    # campos nao detectados ficam vazios (nao herda mapeamento velho errado)
    for _campo, chave, _s in SINONIMOS:
        valores.setdefault(chave, "")
    if cliente:
        chave_cliente = {"customer_name": "CLIENTE_COL_NOME", "customer_phone": "CLIENTE_COL_TELEFONE",
                         "street": "CLIENTE_COL_RUA", "number": "CLIENTE_COL_NUMERO",
                         "district": "CLIENTE_COL_BAIRRO", "city": "CLIENTE_COL_CIDADE",
                         "state": "CLIENTE_COL_UF", "zip_code": "CLIENTE_COL_CEP",
                         "complement": "CLIENTE_COL_COMPLEMENTO", "reference": "CLIENTE_COL_REFERENCIA",
                         "address_full": "CLIENTE_COL_ENDERECO_COMPLETO"}
        valores.update({"CLIENTE_TABELA": cliente["tabela"], "CLIENTE_COL_ID": cliente["col_id"]})
        for campo, chave in chave_cliente.items():
            valores[chave] = cliente["colunas"].get(campo, "")
        print(f"Clientes vem da tabela '{cliente['tabela']}': cada pedido puxa "
              "nome, telefone e endereco de entrega do seu cliente.")
    else:
        valores.update({"CLIENTE_TABELA": "", "CLIENTE_COL_ID": ""})
        for chave in ("CLIENTE_COL_NOME", "CLIENTE_COL_TELEFONE", "CLIENTE_COL_RUA",
                      "CLIENTE_COL_NUMERO", "CLIENTE_COL_BAIRRO", "CLIENTE_COL_CIDADE",
                      "CLIENTE_COL_UF", "CLIENTE_COL_CEP", "CLIENTE_COL_COMPLEMENTO",
                      "CLIENTE_COL_REFERENCIA", "CLIENTE_COL_ENDERECO_COMPLETO"):
            valores[chave] = ""
    if cupom:
        valores.update({"CUPOM_TABELA": cupom["tabela"], "CUPOM_COL_PEDIDO": cupom["col_pedido"],
                        "CUPOM_COL_NUMERO": cupom["col_numero"], "CUPOM_COL_CHAVE": cupom["col_chave"],
                        "CUPOM_COL_ITENS": cupom["col_itens"]})
    else:
        valores.update({"CUPOM_TABELA": "", "CUPOM_COL_PEDIDO": "", "CUPOM_COL_NUMERO": "",
                        "CUPOM_COL_CHAVE": "", "CUPOM_COL_ITENS": ""})
    if itens and not mapa.get("items_summary") and not (cupom and cupom["col_itens"]):
        valores.update({"ITENS_TABELA": itens["tabela"], "ITENS_COL_PEDIDO": itens["col_pedido"],
                        "ITENS_COL_NOME": itens["col_nome"], "ITENS_COL_QTD": itens["col_qtd"]})
        print(f"Itens vem da tabela '{itens['tabela']}' (resumo vai junto no pedido).")
    else:
        valores.update({"ITENS_TABELA": "", "ITENS_COL_PEDIDO": "", "ITENS_COL_NOME": "", "ITENS_COL_QTD": ""})
    gravar_config(valores)
    print("\nConfiguracao salva (uma vez so). Testando...")
    return testar(load_config())


def testar(cfg):
    print("Testando MySQL...")
    try:
        conn = connect_mysql(cfg)
        with conn.cursor() as cur:
            cur.execute("SELECT 1")
        conn.close()
        print("  MySQL OK:", cfg["MYSQL_HOST"], "/", cfg["MYSQL_DATABASE"])
    except Exception as e:
        print(f"  ERRO no MySQL: {e}")
        print("  Confira host, porta, usuario, senha e banco no config.env.")
        return 1
    print("Testando GO Delivery...")
    try:
        status, _ = go_request(cfg, "GET", "/integration/orders/__teste_conexao__")
    except Exception as e:
        print(f"  ERRO de rede ao falar com o GO: {e}")
        print("  Confira a internet da loja e o GO_API_URL no config.env.")
        return 1
    if status in (200, 404):
        print("  GO OK: chave aceita.")
        return 0
    if status in (401, 403):
        print("  ERRO: chave do GO recusada. Gere/cole a chave em Perfil > Integracao de pedidos.")
        return 1
    print(f"  ERRO inesperado do GO (HTTP {status}).")
    return 1


def main():
    setup_log()
    cfg = load_config()
    if "--configurar" in sys.argv:
        return configurar(cfg)
    faltando = [k for k in ("MYSQL_HOST", "MYSQL_USER", "MYSQL_DATABASE", "GO_API_URL", "GO_API_KEY")
                if not cfg.get(k)]
    if faltando:
        print("Falta configurar no config.env:", ", ".join(faltando))
        print("Rode o instalar.bat (Windows) ou: python ponte.py --configurar")
        return 2
    if "--test" in sys.argv:
        return testar(cfg)
    state = load_state()
    if "--once" in sys.argv:
        try:
            n = ciclo(cfg, state)
            log.info("Ciclo unico concluido: %d enviado(s).", n)
            return 0
        except Exception as e:
            log.error("Erro no ciclo: %s", e)
            return 1
    intervalo = max(5, int(cfg.get("INTERVALO_SEGUNDOS", "30")))
    log.info("Ponte GO Delivery iniciada (a cada %ds). Ctrl+C para parar.", intervalo)
    while True:
        try:
            ciclo(cfg, state)
        except KeyboardInterrupt:
            log.info("Ponte parada pelo usuario.")
            return 0
        except Exception as e:
            log.error("Erro no ciclo (tentara de novo): %s", e)
        try:
            time.sleep(intervalo)
        except KeyboardInterrupt:
            log.info("Ponte parada pelo usuario.")
            return 0


if __name__ == "__main__":
    sys.exit(main())
