// CSV injection no export do servidor (rode: npm run test:unit, dentro de server/).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeCsvCell } from '../dist/csv.js';

test('prefixa fórmula/DDE, preserva número e escape', () => {
  assert.equal(escapeCsvCell('=2+5'), "'=2+5");
  assert.equal(escapeCsvCell('@SUM(A1:A9)'), "'@SUM(A1:A9)");
  assert.equal(escapeCsvCell('-2+5'), "'-2+5");
  assert.equal(escapeCsvCell('\t=cmd'), "'\t=cmd");
  assert.equal(escapeCsvCell(-1250), '-1250');
  assert.equal(escapeCsvCell('-1.234,56'), '-1.234,56');
  assert.equal(escapeCsvCell('Loja; Centro'), '"Loja; Centro"');
  assert.equal(escapeCsvCell(null), '');
  assert.equal(escapeCsvCell('Nome normal'), 'Nome normal');
});
