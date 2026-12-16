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
  python ponte.py            roda em loop (intervalo do config)
  python ponte.py --once     um ciclo e sai
  python ponte.py --test     testa MySQL e GO, sem enviar nada
"""
import json
import logging
import os
import re
import sys
import time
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
        if k.startswith(("MYSQL_", "GO_", "COL_", "STATUS_", "MARCA_", "ENVIAR_", "INTERVALO_", "LIMITE_", "TOTAL_")):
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
        "complement": cfg.get("COL_COMPLEMENTO", ""),
        "reference": cfg.get("COL_REFERENCIA", ""),
        "address_full": cfg.get("COL_ENDERECO_COMPLETO", ""),
        "total": cfg.get("COL_VALOR_TOTAL", "valor_total"),
        "invoice_number": cfg.get("COL_NUMERO_NOTA", ""),
        "invoice_key": cfg.get("COL_CHAVE_NOTA", ""),
        "notes": cfg.get("COL_OBSERVACAO", ""),
    }


def buscar_pedidos(cfg, conn):
    tabela = ident(cfg.get("MYSQL_ORDERS_TABLE", "pedidos"), "MYSQL_ORDERS_TABLE")
    cols = colunas(cfg)
    select = []
    for campo, coluna in cols.items():
        if coluna:
            select.append(f"`{ident(coluna, 'COL_*')}` AS {campo}")
    sql = f"SELECT {', '.join(select)} FROM `{tabela}`"
    where, params = [], []
    col_status = cfg.get("COL_STATUS", "status")
    valores = [v.strip() for v in cfg.get("STATUS_FINALIZADO", "finalizado").split(",") if v.strip()]
    if col_status and valores:
        where.append(f"`{ident(col_status, 'COL_STATUS')}` IN ({', '.join(['%s'] * len(valores))})")
        params += valores
    if sim(cfg, "MARCA_NO_BANCO"):
        where.append(f"COALESCE(`{ident(cfg.get('COL_ENVIADO', 'go_enviado'), 'COL_ENVIADO')}`, 0) = 0")
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += f" ORDER BY `{ident(cols['id'], 'COL_ID')}` LIMIT {int(cfg.get('LIMITE_POR_CICLO', '50'))}"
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
        "invoice_number": str(p["invoice_number"]) if p.get("invoice_number") else None,
        "invoice_key": p.get("invoice_key") or None,
        "notes": p.get("notes") or None,
    }
    return {k: v for k, v in body.items() if v is not None}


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
    faltando = [k for k in ("MYSQL_HOST", "MYSQL_USER", "MYSQL_DATABASE", "GO_API_URL", "GO_API_KEY")
                if not cfg.get(k)]
    if faltando:
        print("Falta configurar no config.env:", ", ".join(faltando))
        print("Rode o instalar.bat (Windows) ou copie config.example para config.env e preencha.")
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
