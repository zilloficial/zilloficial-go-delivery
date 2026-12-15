/**
 * Célula de CSV segura contra injeção de fórmula (CSV injection): texto que
 * começa com =, +, -, @, |, tab ou CR pode virar fórmula/DDE ao abrir no
 * Excel/Sheets, então ganha prefixo ' (o Excel mostra o texto, sem executar).
 * Número de verdade (tipo number) e valor monetário/numérico formatado
 * (ex.: "-1.234,56") não são prefixados, para não virar texto na planilha.
 */
export function escapeCsvCell(v: string | number | null | undefined): string {
  if (typeof v === 'number') return String(v);
  let s = String(v ?? '');
  const trimmed = s.replace(/^[ \t\r]+/, '');
  const numeric = /^[+-]?[\d.,\s%]+$/.test(trimmed);
  const first = trimmed.charAt(0);
  if ((first && '=@|'.includes(first)) || (first && '+-'.includes(first) && !numeric) || /^[\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCSV(header: string[], rows: (string | number)[][]): string {
  // ; como separador e BOM para abrir corretamente no Excel em pt-BR
  return '\uFEFF' + [header, ...rows].map((r) => r.map(escapeCsvCell).join(';')).join('\n');
}

export function downloadCSV(filename: string, header: string[], rows: (string | number)[][]) {
  const csv = buildCSV(header, rows);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

export async function downloadPDF(filename: string, title: string, subtitle: string, header: string[], rows: (string | number)[][], totals?: string) {
  const { default: jsPDF } = await import('jspdf');
  const { default: autoTable } = await import('jspdf-autotable');
  const doc = new jsPDF();
  doc.setFillColor(255, 96, 0);
  doc.rect(0, 0, 210, 22, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(16);
  doc.text('GO Delivery', 14, 14);
  doc.setFontSize(9);
  doc.text('Você vende. A gente entrega.', 150, 14);
  doc.setTextColor(16, 16, 16);
  doc.setFontSize(13);
  doc.text(title, 14, 34);
  doc.setFontSize(9);
  doc.setTextColor(119, 119, 119);
  doc.text(subtitle, 14, 40);
  autoTable(doc, {
    startY: 46, head: [header], body: rows.map((r) => r.map(String)),
    headStyles: { fillColor: [16, 16, 16] }, styles: { fontSize: 8 }, alternateRowStyles: { fillColor: [246, 246, 246] },
  });
  if (totals) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const y = (doc as any).lastAutoTable.finalY + 8;
    doc.setTextColor(16, 16, 16);
    doc.setFontSize(11);
    doc.text(totals, 14, y);
  }
  doc.save(filename);
}
