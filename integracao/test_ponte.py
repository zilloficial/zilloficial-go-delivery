#!/usr/bin/env python3
"""Testes da deteccao do assistente da ponte (sem banco).
Rodar: python3 -m unittest integracao/test_ponte.py  (ou direto)"""
import importlib.util
import os
import unittest

spec = importlib.util.spec_from_file_location(
    "ponte", os.path.join(os.path.dirname(__file__), "ponte", "ponte.py"))
ponte = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ponte)

SCHEMA = {
    "clientes": ["id", "nome", "telefone"],
    "vendas": ["id", "cliente_nome", "cliente_telefone", "rua", "numero",
               "bairro", "cidade", "uf", "valor_total", "situacao"],
    "cupons_fiscais": ["id", "venda_id", "numero_cupom", "chave_acesso"],
    "venda_itens": ["id", "venda_id", "descricao", "quantidade"],
    "produtos": ["id", "descricao", "preco"],
}


class DeteccaoTest(unittest.TestCase):
    def test_detecta_tabela_de_pedidos_e_mapeia(self):
        candidatos = ponte.detectar_candidatos(SCHEMA)
        self.assertTrue(candidatos)
        _pontos, tabela, mapa = candidatos[0]
        self.assertEqual(tabela, "vendas")
        self.assertEqual(mapa["customer_name"], "cliente_nome")
        self.assertEqual(mapa["total"], "valor_total")
        self.assertEqual(mapa["status"], "situacao")

    def test_detecta_cupom_em_tabela_propria(self):
        cupom = ponte.detectar_tabela_cupom(SCHEMA, "vendas")
        self.assertEqual(cupom["tabela"], "cupons_fiscais")
        self.assertEqual(cupom["col_pedido"], "venda_id")
        self.assertEqual(cupom["col_numero"], "numero_cupom")
        self.assertEqual(cupom["col_chave"], "chave_acesso")

    def test_detecta_itens(self):
        itens = ponte.detectar_tabela_itens(SCHEMA, "vendas")
        self.assertEqual(itens["tabela"], "venda_itens")
        self.assertEqual(itens["col_nome"], "descricao")
        self.assertEqual(itens["col_qtd"], "quantidade")

    def test_status_finalizado(self):
        self.assertEqual(
            ponte.status_finalizados(["aberto", "finalizado", "cancelado", "emitido"]),
            ["finalizado", "emitido"])

    def test_payload_leva_numero_do_cupom_e_itens(self):
        cfg = {}
        p = {"id": 7, "customer_name": "Maria", "customer_phone": "66999998888",
             "street": "Av. Porto Alegre", "number": "1546", "district": "Centro",
             "city": "Sorriso", "state": "MT", "total": "59.90",
             "cupom_numero": 1234, "items_summary": "2x Pizza; 1x Refri"}
        body = ponte.payload(cfg, p)
        self.assertEqual(body["invoice_number"], "1234")
        self.assertEqual(body["items_summary"], "2x Pizza; 1x Refri")
        self.assertEqual(body["total_cents"], 5990)
        self.assertEqual(body["external_order_id"], "7")


SCHEMA_CLIENTE = {
    "clientes": ["id", "nome", "telefone", "rua", "numero", "bairro",
                 "cidade", "uf", "cep", "complemento"],
    # pedido guarda so o id do cliente; endereco de entrega as vezes
    # vem no pedido (rua_entrega) e tem prioridade sobre o cadastro
    "vendas": ["id", "cliente_id", "rua_entrega", "numero_entrega",
               "valor_total", "situacao"],
    "cupons_fiscais": ["id", "venda_id", "numero_cupom"],
}


class ClienteTabelaPropriaTest(unittest.TestCase):
    def test_detecta_pedido_so_com_id_do_cliente(self):
        candidatos = ponte.detectar_candidatos(SCHEMA_CLIENTE)
        self.assertTrue(candidatos)
        _pontos, tabela, mapa = candidatos[0]
        self.assertEqual(tabela, "vendas")
        self.assertEqual(mapa["customer_id"], "cliente_id")
        self.assertEqual(mapa["street"], "rua_entrega")

    def test_detecta_tabela_de_clientes_com_endereco_completo(self):
        mapa = ponte.sugerir_mapeamento(SCHEMA_CLIENTE["vendas"])
        cliente = ponte.detectar_tabela_cliente(SCHEMA_CLIENTE, "vendas", mapa)
        self.assertEqual(cliente["tabela"], "clientes")
        self.assertEqual(cliente["col_id"], "id")
        self.assertEqual(cliente["colunas"]["customer_name"], "nome")
        self.assertEqual(cliente["colunas"]["zip_code"], "cep")
        self.assertEqual(cliente["colunas"]["complement"], "complemento")

    def test_payload_leva_cep_e_faltando_marca_balcao(self):
        p = {"id": 9, "customer_name": "Joao", "customer_phone": "66988887777",
             "street": "Rua das Flores", "number": "10", "district": "Centro",
             "city": "Sorriso", "state": "MT", "zip_code": "78890-000",
             "total": "30.00"}
        body = ponte.payload({}, p)
        self.assertEqual(body["address"]["zip_code"], "78890000")
        self.assertEqual(ponte.faltando_entrega(p), [])
        balcao = {"id": 10, "customer_name": "Ana", "customer_phone": "66977776666",
                  "total": "20.00"}
        self.assertIn("endereco de entrega", ponte.faltando_entrega(balcao))
        self.assertNotIn("zip_code", ponte.payload({}, balcao)["address"])


if __name__ == "__main__":
    unittest.main()
