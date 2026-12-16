# Rota e geocodificação — estado e saída de produção

Auditoria 2026-12-16. Hoje (código e build publicado):
- Rota/cotação: OSRM público de demonstração (router.project-osrm.org)
  como padrão no servidor (OSRM_URL) e no front (VITE_OSRM_URL).
  Sem SLA, uso razoável não-comercial, máx. 1 req/s, atribuição ODbL/OSRM.
  Cotação recusa estimativa: sem rota real, erro 503 (não cobra errado).
- Endereço: Nominatim público. Política: sem autocomplete, máx. 1 req/s
  no app inteiro, cache obrigatório, identificação por Referer/UA.
  Correção preparada: busca só ao confirmar, cache de sessão, fila 1,1 s.
- Mapa/tiles: tile.openstreetmap.org com atribuição © OpenStreetMap.

Saída antes de volume real (sem contratar nada ainda):
1. OSRM próprio (osrm-backend) com extrato de MT/Brasil numa VPS pequena
   (estimativa honesta: US$ 6–12/mês de VPS 2–4 GB + manutenção nossa);
   apontar OSRM_URL e VITE_OSRM_URL — zero mudança de código.
2. Geocodificação: Nominatim próprio na mesma VPS (extrato regional)
   ou provedor pago com autocomplete (ex.: Photon hospedado, Mapbox,
   Google Places — preço por milhar de buscas, confirmar antes).
   VITE_NOMINATIM_URL já permite trocar sem rebuild de lógica.
3. Tiles: manter OSM com atribuição em volume baixo; em volume alto,
   provedor de tiles ou cache próprio (VITE_MAP_STYLE_URL já existe).
