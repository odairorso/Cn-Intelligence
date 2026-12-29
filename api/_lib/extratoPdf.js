/**
 * Leitor determinístico de extratos bancários em PDF (Sicredi e Banco do Brasil) — PRD Seção 4.
 * - Usa `unpdf` (serverless-safe, sem worker externo).
 * - Identifica a conta pelo número dentro do PDF (nunca pelo nome do arquivo).
 * - Filtra BB Rende Fácil, linhas de saldo e Lançamentos Futuros (retornando futuros apenas como aviso).
 * - Valida se a soma das linhas fecha com o saldo final antes de liberar qualquer proposta.
 */

import { extractText, getDocumentProxy } from 'unpdf';
import {
  matchBankAccount,
  extractCpfCnpjFromBankText,
  isRendeFacilLine,
  isBalanceOrFutureLine,
  isPixRejeitadoLine,
  normalizeText,
} from './extratoOfx.js';

function parseBrAmount(raw) {
  const s = String(raw || '').trim().replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function brDateToIso(br) {
  const m = String(br || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

/**
 * Diferencia um PDF de Extrato Bancário de um PDF de Boleto / Folha de Pagamento.
 */
export function isExtratoPdfText(text) {
  const t = normalizeText(text);
  if (!t || t.length < 80) return false;
  // Boletos têm ficha de compensação / beneficiário / nosso número
  if (/\b(FICHA\s+DE\s+COMPENSACAO|LOCAL\s+DE\s+PAGAMENTO|NOSSO\s+NUMERO)\b/.test(t)) return false;
  const hasExtratoHeader =
    /\bEXTRATO\s+DE\s+CONTA\s+CORRENTE\b/.test(t) ||
    (/\bCOOPERATIVA\s*:\s*0?903\b/.test(t) && /\bEXTRATO\b/.test(t)) ||
    (/\bSALDO\s+ANTERIOR\b/.test(t) && /\bCONTA\s*(CORRENTE)?\s*:?\s*\d{4,6}-?[0-9X]\b/.test(t));
  return hasExtratoHeader;
}

export async function extractRawPdfText(bufferOrBase64) {
  const buf = Buffer.isBuffer(bufferOrBase64)
    ? bufferOrBase64
    : Buffer.from(String(bufferOrBase64 || ''), 'base64');
  if (buf.length < 32) return '';
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: true });
  try { await pdf.destroy?.(); } catch { /* ignore */ }
  return String(text || '');
}

function parseSicrediPdfText(text, banksList) {
  const acctMatch = text.match(/Conta:\s*([0-9]+-[0-9X])/i);
  const acctId = acctMatch ? acctMatch[1].trim() : '';
  const contaSistema = matchBankAccount('748', acctId, banksList);

  const saldoAntMatch = text.match(/SALDO\s+ANTERIOR\s+(-?[\d.]+,\d{2})/i);
  const saldoAnterior = saldoAntMatch ? parseBrAmount(saldoAntMatch[1]) : null;

  const saldoAtualMatch = text.match(/Saldo\s+Atual\s+R\$\s*(-?[\d.]+,\d{2})/i);
  let saldoFinal = saldoAtualMatch ? parseBrAmount(saldoAtualMatch[1]) : null;

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const movimentos = [];
  let ordem = 0;
  let lastRunningBal = saldoAnterior;

  // Formato Sicredi: "01/12/2026 RECEBIMENTO PIX ... 1.774,00 391.290,81"
  const rowRe = /^(\d{2}\/\d{2}\/\d{4})\s+(.+?)\s+(-?[\d.]+,\d{2})\s+(-?[\d.]+,\d{2})$/;
  for (const line of lines) {
    const m = line.match(rowRe);
    if (!m) continue;
    const data = brDateToIso(m[1]);
    const desc = m[2].trim();
    const valor = parseBrAmount(m[3]);
    const saldoLinha = parseBrAmount(m[4]);
    if (!data || valor === null || valor === 0) continue;

    ordem += 1;
    lastRunningBal = saldoLinha;
    movimentos.push({
      indiceOfx: ordem,
      ordemExtrato: ordem,
      data,
      valor,
      valorAbs: Math.round(Math.abs(valor) * 100) / 100,
      direcao: valor >= 0 ? 'CREDITO' : 'DEBITO',
      trnType: valor >= 0 ? 'CREDIT' : 'DEBIT',
      fitid: '',
      checknum: '',
      name: '',
      memo: desc,
      textoBanco: desc,
      cpfCnpj: extractCpfCnpjFromBankText(desc),
      isRendeFacil: false,
      isSaldoOuFuturo: false,
      isPixRejeitado: isPixRejeitadoLine('', desc),
      parPixRejeitadoFitid: null,
    });
  }

  if (saldoFinal === null) saldoFinal = lastRunningBal;

  const totalCreditos = Math.round(movimentos.filter((m) => m.valor > 0).reduce((a, b) => a + b.valor, 0) * 100) / 100;
  const totalDebitos = Math.round(movimentos.filter((m) => m.valor < 0).reduce((a, b) => a + b.valorAbs, 0) * 100) / 100;
  const movimentoLiquido = Math.round((totalCreditos - totalDebitos) * 100) / 100;

  const saldoEsperado = saldoAnterior !== null ? Math.round((saldoAnterior + movimentoLiquido) * 100) / 100 : null;
  const diferencaSaldo = saldoEsperado !== null && saldoFinal !== null
    ? Math.round((saldoEsperado - saldoFinal) * 100) / 100
    : null;
  const saldoFechou = diferencaSaldo !== null && Math.abs(diferencaSaldo) <= 0.02;

  return {
    formato: 'PDF',
    bankId: '748',
    acctId,
    contaSistema,
    periodo: {
      inicio: movimentos[0]?.data || null,
      fim: movimentos[movimentos.length - 1]?.data || null,
    },
    saldoAnterior,
    saldoFinalOfx: saldoFinal,
    saldoFechou,
    diferencaSaldo,
    avisosFuturos: [],
    resumo: {
      totalLinhasOfx: movimentos.length,
      totalMovimentosReais: movimentos.length,
      totalRendeFacilIgnorados: 0,
      totalSaldoFuturoIgnorados: 0,
      totalParesPixRejeitado: 0,
      totalCreditos,
      totalDebitos,
      movimentoLiquido,
      rendeFacilLiquido: 0,
    },
    movimentos,
    ignoradosRendeFacil: [],
    ignoradosSaldoFuturo: [],
    paresPixRejeitado: [],
  };
}

function parseBbPdfText(text, banksList) {
  const acctMatch = text.match(/Conta(?:\s+corrente)?\s*:?\s*([0-9]+-[0-9X])/i);
  const acctId = acctMatch ? acctMatch[1].trim() : '';
  const contaSistema = matchBankAccount('1', acctId, banksList);

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // Separa seção de Lançamentos Futuros (PRD Seção 4: nunca viram movimentos pagos, apenas avisar!)
  const futurosIdx = lines.findIndex((l) => /^Lan[cç]amentos\s+Futuros$/i.test(l));
  const mainLines = futurosIdx >= 0 ? lines.slice(0, futurosIdx) : lines;
  const futureLines = futurosIdx >= 0 ? lines.slice(futurosIdx + 1) : [];

  const avisosFuturos = [];
  for (const fl of futureLines) {
    const fm = fl.match(/^(\d{2}\/\d{2}\/\d{4})\s+(.+?)\s+([\d.]+,\d{2})\s*\(([+-])\)$/);
    if (fm && fm[1] !== '00/00/0000') {
      const val = parseBrAmount(fm[3]);
      if (val && val > 0) {
        avisosFuturos.push({
          data: brDateToIso(fm[1]),
          historico: fm[2].trim(),
          valor: fm[4] === '-' ? -val : val,
        });
      }
    }
  }

  let saldoAnterior = 0;
  let saldoFinal = null;
  const movimentos = [];
  const ignoradosRendeFacil = [];
  const ignoradosSaldoFuturo = [];

  // No extrato BB PDF, um registro começa com DD/MM/YYYY e pode ocupar 1-3 linhas até aparecer "valor (+)/(-)" ou "valor C/D"
  let current = null;
  const flushCurrent = () => {
    if (!current) return;
    const rawBlock = current.parts.join(' ').replace(/\s+/g, ' ').trim();
    current = null;

    if (/^Saldo\s+Anterior\b/i.test(rawBlock)) {
      const sm = rawBlock.match(/([\d.]+,\d{2})\s*(?:\(([+-])\)|([CD]))/);
      if (sm) {
        const v = parseBrAmount(sm[1]) || 0;
        saldoAnterior = (sm[2] === '-' || sm[3] === 'D') ? -v : v;
      }
      return;
    }
    if (/\bS\s*A\s*L\s*D\s*O\b/i.test(rawBlock)) {
      const sm = rawBlock.match(/([\d.]+,\d{2})\s*(?:\(([+-])\)|([CD]))/);
      if (sm) {
        const v = parseBrAmount(sm[1]) || 0;
        saldoFinal = (sm[2] === '-' || sm[3] === 'D') ? -v : v;
      }
      return;
    }

    // Extrai valor + sinal: "1.322,34 (-)" ou "1.322,34 D"
    const vm = rawBlock.match(/([\d.]+,\d{2})\s*(?:\(([+-])\)|([CD]))/);
    if (!vm) return;
    const valAbs = parseBrAmount(vm[1]);
    if (!valAbs || valAbs === 0) return;
    const isNeg = vm[2] === '-' || vm[3] === 'D';
    const valor = isNeg ? -valAbs : valAbs;

    const desc = rawBlock.replace(vm[0], '').replace(/\s+/g, ' ').trim();
    const item = {
      indiceOfx: movimentos.length + ignoradosRendeFacil.length + 1,
      ordemExtrato: null,
      data: current?.data,
      valor,
      valorAbs,
      direcao: valor >= 0 ? 'CREDITO' : 'DEBITO',
      trnType: valor >= 0 ? 'CREDIT' : 'DEBIT',
      fitid: '',
      checknum: '',
      name: '',
      memo: desc,
      textoBanco: desc,
      cpfCnpj: extractCpfCnpjFromBankText(desc),
      isRendeFacil: isRendeFacilLine('', desc),
      isSaldoOuFuturo: isBalanceOrFutureLine('', desc),
      isPixRejeitado: isPixRejeitadoLine('', desc),
      parPixRejeitadoFitid: null,
    };

    if (item.isSaldoOuFuturo) {
      ignoradosSaldoFuturo.push(item);
      return;
    }
    if (item.isRendeFacil) {
      ignoradosRendeFacil.push(item);
      return;
    }

    item.ordemExtrato = movimentos.length + 1;
    movimentos.push(item);
  };

  for (const line of mainLines) {
    if (/^Informa[cç][oõ]es\s+Adicionais$/i.test(line)) {
      flushCurrent();
      break;
    }
    const dm = line.match(/^(\d{2}\/\d{2}\/\d{4})\s+(.*)$/);
    if (dm) {
      if (current) {
        const savedData = current.data;
        const savedParts = current.parts;
        current = null;
        // Re-inject via helper
        current = { data: savedData, parts: savedParts };
        const tmpData = savedData;
        const rawBlock = savedParts.join(' ').replace(/\s+/g, ' ').trim();
        current = null;
        processBbBlock(tmpData, rawBlock);
      }
      current = { data: brDateToIso(dm[1]), parts: [dm[2]] };
    } else if (current) {
      current.parts.push(line);
    }
  }
  if (current) {
    processBbBlock(current.data, current.parts.join(' ').replace(/\s+/g, ' ').trim());
  }

  function processBbBlock(dataIso, rawBlock) {
    if (!dataIso) return;
    if (/\bSaldo\s+Anterior\b/i.test(rawBlock)) {
      const sm = rawBlock.match(/([\d.]+,\d{2})\s*(?:\(([+-])\)|([CD]))/);
      if (sm) {
        const v = parseBrAmount(sm[1]) || 0;
        saldoAnterior = (sm[2] === '-' || sm[3] === 'D') ? -v : v;
      }
      return;
    }
    if (/\bS\s*A\s*L\s*D\s*O\b/i.test(rawBlock)) {
      const sm = rawBlock.match(/([\d.]+,\d{2})\s*(?:\(([+-])\)|([CD]))/);
      if (sm) {
        const v = parseBrAmount(sm[1]) || 0;
        saldoFinal = (sm[2] === '-' || sm[3] === 'D') ? -v : v;
      }
      return;
    }
    if (/\bSaldo\s+do\s+dia\b/i.test(rawBlock)) {
      return;
    }

    const vm = rawBlock.match(/([\d.]+,\d{2})\s*(?:\(([+-])\)|([CD]))/);
    if (!vm) return;
    const valAbs = parseBrAmount(vm[1]);
    if (!valAbs || valAbs === 0) return;
    const isNeg = vm[2] === '-' || vm[3] === 'D';
    const valor = isNeg ? -valAbs : valAbs;
    const desc = rawBlock.replace(vm[0], '').replace(/\s+/g, ' ').trim();

    const item = {
      indiceOfx: movimentos.length + ignoradosRendeFacil.length + 1,
      ordemExtrato: null,
      data: dataIso,
      valor,
      valorAbs,
      direcao: valor >= 0 ? 'CREDITO' : 'DEBITO',
      trnType: valor >= 0 ? 'CREDIT' : 'DEBIT',
      fitid: '',
      checknum: '',
      name: '',
      memo: desc,
      textoBanco: desc,
      cpfCnpj: extractCpfCnpjFromBankText(desc),
      isRendeFacil: isRendeFacilLine('', desc),
      isSaldoOuFuturo: isBalanceOrFutureLine('', desc),
      isPixRejeitado: isPixRejeitadoLine('', desc),
      parPixRejeitadoFitid: null,
    };

    if (item.isSaldoOuFuturo) {
      ignoradosSaldoFuturo.push(item);
      return;
    }
    if (item.isRendeFacil) {
      ignoradosRendeFacil.push(item);
      return;
    }
    item.ordemExtrato = movimentos.length + 1;
    movimentos.push(item);
  }

  const totalCreditos = Math.round(movimentos.filter((m) => m.valor > 0).reduce((a, b) => a + b.valor, 0) * 100) / 100;
  const totalDebitos = Math.round(movimentos.filter((m) => m.valor < 0).reduce((a, b) => a + b.valorAbs, 0) * 100) / 100;
  const movimentoLiquido = Math.round((totalCreditos - totalDebitos) * 100) / 100;
  const rendeFacilLiquido = Math.round(ignoradosRendeFacil.reduce((a, b) => a + b.valor, 0) * 100) / 100;

  const saldoEsperado = Math.round((saldoAnterior + movimentoLiquido + rendeFacilLiquido) * 100) / 100;
  const diferencaSaldo = saldoFinal !== null ? Math.round((saldoEsperado - saldoFinal) * 100) / 100 : null;
  const saldoFechou = diferencaSaldo !== null && Math.abs(diferencaSaldo) <= 0.02;

  return {
    formato: 'PDF',
    bankId: '1',
    acctId,
    contaSistema,
    periodo: {
      inicio: movimentos[0]?.data || null,
      fim: movimentos[movimentos.length - 1]?.data || null,
    },
    saldoAnterior,
    saldoFinalOfx: saldoFinal,
    saldoFechou,
    diferencaSaldo,
    avisosFuturos,
    resumo: {
      totalLinhasOfx: movimentos.length + ignoradosRendeFacil.length,
      totalMovimentosReais: movimentos.length,
      totalRendeFacilIgnorados: ignoradosRendeFacil.length,
      totalSaldoFuturoIgnorados: ignoradosSaldoFuturo.length,
      totalParesPixRejeitado: 0,
      totalCreditos,
      totalDebitos,
      movimentoLiquido,
      rendeFacilLiquido,
    },
    movimentos,
    ignoradosRendeFacil,
    ignoradosSaldoFuturo,
    paresPixRejeitado: [],
  };
}

/**
 * Faz o parse de um PDF de extrato bancário (Sicredi ou BB) e valida o fechamento de saldo.
 */
export async function parsePdfExtrato(bufferOrBase64, banksList = []) {
  const text = await extractRawPdfText(bufferOrBase64);
  if (!isExtratoPdfText(text)) {
    throw new Error('PDF não reconhecido como extrato bancário (Sicredi ou Banco do Brasil).');
  }
  const isSicredi = /\bCOOPERATIVA\s*:\s*0?903\b/i.test(text) || /\bSICREDI\b/i.test(text);
  return isSicredi ? parseSicrediPdfText(text, banksList) : parseBbPdfText(text, banksList);
}
