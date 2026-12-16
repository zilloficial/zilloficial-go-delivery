// Ativações obrigatórias: servidor recusa motoboy online sem GPS.
// Sem Postgres: contrato da rota, como nas etapas anteriores.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const courierRoutes = readFileSync(new URL('../src/routes/courier.ts', import.meta.url), 'utf8');

test('ficar online sem coordenadas é recusado (GPS obrigatório)', () => {
  assert.match(courierRoutes, /b\.lat == null \|\| b\.lng == null/);
  assert.match(courierRoutes, /'gps_required'/);
  assert.match(courierRoutes, /Ative o GPS\/localização para ficar online/);
});
