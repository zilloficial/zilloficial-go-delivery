import { describe, expect, it } from 'vitest';
import { buildCSV, escapeCsvCell } from './export';

describe('CSV injection (escapeCsvCell)', () => {
  it('prefixa células que virariam fórmula/DDE no Excel', () => {
    expect(escapeCsvCell('=2+5')).toBe("'=2+5");
    expect(escapeCsvCell('+2+5')).toBe("'+2+5");
    expect(escapeCsvCell('-2+5')).toBe("'-2+5");
    expect(escapeCsvCell('@SUM(A1:A9)')).toBe("'@SUM(A1:A9)");
    expect(escapeCsvCell('|calc')).toBe("'|calc");
    expect(escapeCsvCell('\t=cmd')).toBe("'\t=cmd");
    expect(escapeCsvCell('  =cmd')).toBe("'  =cmd");
  });

  it('não prefixa número nem valor monetário formatado', () => {
    expect(escapeCsvCell(-12.5)).toBe('-12.5');
    expect(escapeCsvCell('-1.234,56')).toBe('-1.234,56');
  });

  it('mantém escape de separador/aspas/quebra de linha', () => {
    expect(escapeCsvCell('Loja; Centro')).toBe('"Loja; Centro"');
    expect(escapeCsvCell('disse "oi"')).toBe('"disse ""oi"""');
    expect(escapeCsvCell('linha1\nlinha2')).toBe('"linha1\nlinha2"');
    expect(escapeCsvCell('Nome normal')).toBe('Nome normal');
    expect(escapeCsvCell('')).toBe('');
    expect(escapeCsvCell(null)).toBe('');
  });

  it('buildCSV neutraliza linhas e mantém BOM + separador ;', () => {
    const csv = buildCSV(['nome', 'valor'], [['=HYPERLINK("x")', '10,00'], ['Loja', -5]]);
    expect(csv.startsWith('﻿nome;valor\n')).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""x"")";10,00`);
    expect(csv).toContain('Loja;-5');
  });
});
