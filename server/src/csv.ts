/**
 * Célula de CSV segura contra injeção de fórmula (CSV injection): texto que
 * começa com =, +, -, @, |, tab ou CR pode virar fórmula/DDE ao abrir no
 * Excel/Sheets, então ganha prefixo ' (o Excel mostra o texto, sem executar).
 * Número de verdade (tipo number) e valor monetário/numérico formatado
 * (ex.: "-1.234,56") não são prefixados, para não virar texto na planilha.
 * Mesma regra do front em src/lib/export.ts.
 */
export function escapeCsvCell(v: unknown): string {
  if (typeof v === 'number') return String(v);
  let s = v == null ? '' : String(v);
  const trimmed = s.replace(/^[ \t\r]+/, '');
  const numeric = /^[+-]?[\d.,\s%]+$/.test(trimmed);
  const first = trimmed.charAt(0);
  if ((first && '=@|'.includes(first)) || (first && '+-'.includes(first) && !numeric) || /^[\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
