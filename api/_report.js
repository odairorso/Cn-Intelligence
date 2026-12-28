// Relatório financeiro em PDF (extrato de lançamentos).
// Extraído de api/_handlers/aiAssistant.js — fonte única de geração de relatório.
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { fmtBRL, fmtNum } from './_fmt.js';

export function generateReportPdfBuffer(title, data) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 10;
  const contentW = pageWidth - margin * 2;
  const localNow = new Date(Date.now() - 4 * 60 * 60 * 1000);
  const dd = String(localNow.getUTCDate()).padStart(2, '0');
  const mm = String(localNow.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = localNow.getUTCFullYear();
  const hh = String(localNow.getUTCHours()).padStart(2, '0');
  const min = String(localNow.getUTCMinutes()).padStart(2, '0');
  const nowBr = `${dd}/${mm}/${yyyy} ${hh}:${min}`;

  // 1. Cabeçalho igual ao RelatoriosTab.tsx (título caixa alta + linha azul #3b82f6)
  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(30, 41, 59); // #1e293b
  doc.text(String(title || 'RELATÓRIO FINANCEIRO').toUpperCase(), margin, 14);

  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(100, 116, 139); // #64748b
  doc.text(`Gerado em: ${nowBr}`, pageWidth - margin, 14, { align: 'right' });

  const f = data.filtros || {};
  const filterParts = [];
  filterParts.push(f.empresa ? `Empresa: ${f.empresa}` : 'Grupo CN - Todas as Empresas');
  if (f.conta_contabil) filterParts.push(`Conta: ${f.conta_contabil}`);
  if (f.termo) filterParts.push(`Busca: ${f.termo}`);
  if (f.dataInicio || f.dataFim) filterParts.push(`Período: ${f.dataInicio || '...'} a ${f.dataFim || '...'}`);
  if (f.status && f.status !== 'TODOS') filterParts.push(`Status: ${f.status}`);

  doc.setFontSize(7.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(100, 116, 139);
  doc.text(filterParts.join('  |  ').slice(0, 115), margin, 18.8);

  doc.setDrawColor(59, 130, 246); // #3b82f6
  doc.setLineWidth(0.7);
  doc.line(margin, 21.2, pageWidth - margin, 21.2);

  // 2. 4 Caixas de Resumo (idênticas ao .summary-boxes do RelatoriosTab.tsx)
  const r = data.resumo;
  const resultadoLiquido = Number(r.soma_receitas || 0) - Number(r.soma_despesas || 0);
  const openCount = data.lancamentos.filter((tx) => tx.status !== 'PAGO').length;
  const jurosTotal = data.lancamentos.reduce((acc, tx) => acc + Number(tx.juros || 0), 0);

  const cards = [
    { label: 'TOTAL MOVIMENTADO', value: fmtBRL(r.soma_total), sub: `${r.qtd_total} registros`, bg: [255, 255, 255], border: [226, 232, 240], valColor: [30, 41, 59] },
    { label: 'RECEITAS', value: fmtBRL(r.soma_receitas), sub: 'Entradas', bg: [236, 253, 245], border: [16, 185, 129], valColor: [30, 41, 59] },
    { label: 'DESPESAS', value: fmtBRL(r.soma_despesas), sub: 'Saídas', bg: [255, 245, 245], border: [239, 68, 68], valColor: [30, 41, 59] },
    { label: 'EM ABERTO (TOTAL)', value: fmtBRL(r.soma_aberto), sub: `${openCount} ITENS EM ABERTO`, bg: [255, 251, 235], border: [245, 158, 11], valColor: [180, 83, 9] },
  ];

  const cardY = 24;
  const cardH = 15;
  const gap = 2.5;
  const cardW = (contentW - gap * 3) / 4;

  cards.forEach((c, idx) => {
    const x = margin + idx * (cardW + gap);
    doc.setFillColor(...c.bg);
    doc.setDrawColor(...c.border);
    doc.setLineWidth(0.35);
    doc.roundedRect(x, cardY, cardW, cardH, 1.5, 1.5, 'FD');

    doc.setFontSize(6);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(100, 116, 139);
    doc.text(c.label, x + cardW / 2, cardY + 4.3, { align: 'center' });

    doc.setFontSize(9.5);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...c.valColor);
    doc.text(c.value, x + cardW / 2, cardY + 9.6, { align: 'center' });

    doc.setFontSize(6);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(idx === 3 ? 180 : 100, idx === 3 ? 83 : 116, idx === 3 ? 9 : 139);
    doc.text(c.sub, x + cardW / 2, cardY + 13.3, { align: 'center' });
  });

  // 3. Tabela com as mesmas 11 colunas do RelatoriosTab.tsx
  const tableRows = data.lancamentos.map((tx, i) => {
    const isRev = tx.tipo === 'RECEITA';
    return [
      String(i + 1),
      isRev ? 'RECEITA' : 'DESPESA',
      String(tx.fornecedor || 'NÃO INFORMADO').slice(0, 26),
      String(tx.descricao || '-').slice(0, 26),
      String(tx.empresa || '-').slice(0, 12),
      tx.vencimento || '-',
      tx.pagamento || '-',
      fmtNum(tx.valor_base),
      tx.juros > 0 ? fmtNum(tx.juros) : '-',
      `${isRev ? '' : '-'}${fmtNum(tx.valor_total)}`,
      tx.status || '-',
    ];
  });

  // Linha final de Resumo de Saldos (igual .total-row do RelatoriosTab.tsx)
  const totalRow = [
    { content: 'RESUMO DE SALDOS', colSpan: 7, styles: { halign: 'right', fontStyle: 'bold', fillColor: [241, 245, 249], textColor: [30, 41, 59] } },
    { content: `(+) ${fmtNum(r.soma_receitas)}\n(-) ${fmtNum(r.soma_despesas)}`, styles: { halign: 'right', fontSize: 6, fillColor: [241, 245, 249], textColor: [100, 116, 139] } },
    { content: jurosTotal > 0 ? fmtNum(jurosTotal) : '-', styles: { halign: 'right', fontStyle: 'bold', fillColor: [241, 245, 249], textColor: [239, 68, 68] } },
    { content: fmtBRL(resultadoLiquido), styles: { halign: 'right', fontStyle: 'bold', fillColor: [241, 245, 249], textColor: resultadoLiquido >= 0 ? [16, 185, 129] : [239, 68, 68] } },
    { content: `${r.qtd_total} reg.`, styles: { halign: 'center', fontStyle: 'bold', fillColor: [241, 245, 249], textColor: [100, 116, 139] } },
  ];

  const bodyData = tableRows.length > 0
    ? [...tableRows, totalRow]
    : [[{ content: 'Nenhum lançamento encontrado para este filtro', colSpan: 11, styles: { halign: 'center', textColor: [100, 116, 139] } }]];

  autoTable(doc, {
    startY: cardY + cardH + 4,
    margin: { left: margin, right: margin, bottom: 14 },
    head: [['#', 'TIPO', 'FORNECEDOR', 'DESCRIÇÃO', 'EMPRESA', 'VENC.', 'PAGTO', 'VALOR', 'JUROS', 'TOTAL', 'STATUS']],
    body: bodyData,
    styles: {
      fontSize: 6.5,
      cellPadding: 1.5,
      textColor: [51, 51, 51],
      lineColor: [226, 232, 240],
      lineWidth: 0.15,
    },
    headStyles: {
      fillColor: [248, 250, 252], // #f8fafc
      textColor: [71, 85, 105],   // #475569
      fontStyle: 'bold',
      fontSize: 6,
      halign: 'center',
    },
    columnStyles: {
      0: { cellWidth: 7, halign: 'center' },
      1: { cellWidth: 14, halign: 'center', fontStyle: 'bold' },
      2: { cellWidth: 34, fontStyle: 'bold' },
      3: { cellWidth: 33 },
      4: { cellWidth: 16, halign: 'center' },
      5: { cellWidth: 15, halign: 'center' },
      6: { cellWidth: 15, halign: 'center' },
      7: { cellWidth: 15, halign: 'right' },
      8: { cellWidth: 11, halign: 'right' },
      9: { cellWidth: 16, halign: 'right', fontStyle: 'bold' },
      10: { cellWidth: 14, halign: 'center', fontStyle: 'bold' },
    },
    didParseCell(hookData) {
      if (hookData.section !== 'body') return;
      if (hookData.row.index >= data.lancamentos.length) return; // linha total
      const tx = data.lancamentos[hookData.row.index];
      if (!tx) return;

      const isRev = tx.tipo === 'RECEITA';
      const isNaoPago = tx.status !== 'PAGO';

      // Fundo da linha igual ao RelatoriosTab.tsx
      if (tx.status === 'VENCIDO') hookData.cell.styles.fillColor = [255, 245, 245]; // #fff5f5
      else if (tx.status === 'PENDENTE') hookData.cell.styles.fillColor = [255, 251, 235]; // #fffbeb

      if (hookData.column.index === 1) {
        hookData.cell.styles.textColor = isRev ? [16, 185, 129] : [239, 68, 68];
      } else if (hookData.column.index === 7 && isNaoPago) {
        hookData.cell.styles.textColor = [245, 158, 11];
        hookData.cell.styles.fontStyle = 'bold';
      } else if (hookData.column.index === 8) {
        hookData.cell.styles.textColor = isNaoPago ? [245, 158, 11] : [239, 68, 68];
      } else if (hookData.column.index === 9) {
        hookData.cell.styles.textColor = isNaoPago ? [245, 158, 11] : (isRev ? [16, 185, 129] : [239, 68, 68]);
      } else if (hookData.column.index === 10) {
        if (tx.status === 'PAGO') hookData.cell.styles.textColor = [16, 185, 129];
        else if (tx.status === 'VENCIDO') hookData.cell.styles.textColor = [239, 68, 68];
        else hookData.cell.styles.textColor = [245, 158, 11];
      }
    },
    didDrawPage() {
      const pageNum = doc.getNumberOfPages();
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.2);
      doc.line(margin, pageHeight - 10, pageWidth - margin, pageHeight - 10);
      doc.setFontSize(6.5);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(148, 163, 184);
      doc.text(
        `Documento gerado eletronicamente pelo sistema Cn-Intelligence em ${nowBr}.`,
        pageWidth / 2,
        pageHeight - 6,
        { align: 'center' }
      );
      doc.text(`Pág. ${pageNum}`, pageWidth - margin, pageHeight - 6);
    },
  });

  const arrayBuffer = doc.output('arraybuffer');
  const safeSlug = String(title || 'relatorio-cn')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'relatorio-cn';

  return {
    filename: `${safeSlug}-${new Date().toISOString().slice(0, 10)}.pdf`,
    buffer: Buffer.from(arrayBuffer),
  };
}
