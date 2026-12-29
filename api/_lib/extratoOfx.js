/**
 * Parser determinístico de extratos bancários OFX (BB e Sicredi) — PRD Seções 3, 4 e 8.
 * - Reconhece OFX pelo conteúdo (OFXHEADER / <OFX>), mesmo sem extensão .ofx.
 * - Decodifica Windows-1252 por padrão (ou UTF-8 se declarado no cabeçalho).
 * - Identifica conta pelo BANKID + ACCTID (ex.: Sicredi 9030000000344292 -> 34429-2).
 * - Filtra BB Rende Fácil e linhas de saldo/lançamentos futuros.
 * - Pareia Pix Rejeitado com o respectivo Pix Enviado.
 * - Preserva a ordem exata do extrato (ordem_extrato = 1, 2, 3...).
 */

const normalizeDigits = (s) => String(s || '').replace(/\D/g, '');
const normalizeAcctAlnum = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

export function normalizeText(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function isOfxContent(input) {
  const sample = Buffer.isBuffer(input) || input instanceof Uint8Array
    ? new TextDecoder('windows-1252').decode(input.slice(0, 1024))
    : String(input || '').slice(0, 1024);
  return /OFXHEADER\s*:/i.test(sample) || /<OFX>/i.test(sample) || /<STMTTRN>/i.test(sample);
}

export function decodeOfxBuffer(input) {
  if (typeof input === 'string') return input;
  const bytes = Buffer.isBuffer(input) ? input : new Uint8Array(input || []);
  const head = new TextDecoder('latin1').decode(bytes.slice(0, 512));
  const isUtf8 = /CHARSET\s*:\s*UTF-?8/i.test(head) || /ENCODING\s*:\s*UTF-?8/i.test(head);
  return new TextDecoder(isUtf8 ? 'utf-8' : 'windows-1252').decode(bytes);
}

function readTag(block, tagName) {
  const re = new RegExp(`<${tagName}>([^\\r\\n<]+)`, 'i');
  const m = block.match(re);
  return m ? m[1].trim() : '';
}

function parseOfxDate(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 8) return null;
  const y = digits.slice(0, 4);
  const m = digits.slice(4, 6);
  const d = digits.slice(6, 8);
  return `${y}-${m}-${d}`;
}

function parseOfxAmount(raw) {
  const cleaned = String(raw || '').trim().replace(',', '.');
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

/**
 * Extrai CPF (11 dígitos) ou CNPJ (14 dígitos) de um texto bancário (MEMO/NAME).
 * Trata CPFs com zeros à esquerda no padrão BB (ex: 00001641418125 -> 1641418125? ou 11 dígitos).
 */
export function extractCpfCnpjFromBankText(text) {
  const raw = String(text || '');
  // Formato pontuado (ex: 22.507.714 ou 65.297.589 ou 00.000.000/0001-00)
  const cnpjFmt = raw.match(/\b(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})\b/);
  if (cnpjFmt) return normalizeDigits(cnpjFmt[1]);
  const cpfFmt = raw.match(/\b(\d{3}\.\d{3}\.\d{3}-\d{2})\b/);
  if (cpfFmt) return normalizeDigits(cpfFmt[1]);

  // Sequência contínua de 11 ou 14 dígitos (padrão PIX BB / Sicredi)
  const matches = [...raw.matchAll(/\b(\d{11,14})\b/g)].map((m) => m[1]);
  for (const seq of matches) {
    if (seq.length === 14) {
      // No BB, às vezes CPF vem preenchido com 3 zeros à esquerda (000XXXXXXXXXXX)
      if (seq.startsWith('000') && !seq.slice(8, 12).startsWith('0001')) {
        return seq.slice(3);
      }
      return seq;
    }
    if (seq.length === 11) return seq;
  }
  return null;
}

/**
 * Mapeamento conhecido do Grupo CN (PRD Seção 3), usado como fallback caso o banco no DB
 * não tenha agência/conta preenchidos, mas priorizando sempre a lista real de `public.banks`.
 */
const KNOWN_ACCOUNTS = [
  { bankCode: '1', acctAlnum: '426172', nomePadrao: 'BB Cei', titular: 'CENTRO E ITAQUIRAI LTDA', agenciaEsperada: '0954-7' },
  { bankCode: '1', acctAlnum: '40151X', nomePadrao: 'BB FACEMS', titular: 'FACULDADE C E M G S E EP', agenciaEsperada: '0954-7' },
  { bankCode: '1', acctAlnum: '458937', nomePadrao: 'BB UNOPAR', titular: 'INSTITUTO C EDUCACAO LTDA', agenciaEsperada: '0954-7' },
  { bankCode: '1', acctAlnum: '480851', nomePadrao: 'BB CN', titular: 'COLEGIO NAVIRAI LTDA', agenciaEsperada: '0954-7' },
  { bankCode: '1', acctAlnum: '484520', nomePadrao: 'BB E.C.C.C', titular: 'E.C.C.C', agenciaEsperada: '0954-7' },
  { bankCode: '1', acctAlnum: '495867', nomePadrao: 'BB Cen', titular: 'CEN', agenciaEsperada: '0954-7' },
  { bankCode: '748', acctAlnum: '344292', nomePadrao: 'Sicredi CN', titular: 'COLEGIO NAVIRAI LTDA', agenciaEsperada: '0903' },
];

/**
 * Identifica a conta do sistema pelo BANKID + ACCTID de dentro do OFX (nunca pelo nome do arquivo).
 * Reconhece inclusive o padrão Sicredi (9030000000344292 -> conta 34429-2).
 */
export function matchBankAccount(bankId, acctId, banksList = []) {
  const cleanBankCode = String(bankId || '').replace(/^0+/, '').trim();
  const cleanAcct = normalizeAcctAlnum(acctId);
  if (!cleanAcct) return null;

  const isAccountMatch = (dbConta) => {
    const dbAlnum = normalizeAcctAlnum(dbConta);
    if (!dbAlnum) return false;
    if (dbAlnum === cleanAcct) return true;
    // Sicredi: ACCTID 9030000000344292 termina com 344292 (mesma conta 34429-2)
    if (cleanAcct.length > dbAlnum.length && cleanAcct.endsWith(dbAlnum) && dbAlnum.length >= 5) {
      return true;
    }
    return false;
  };

  for (const b of banksList) {
    if (!b || !b.conta) continue;
    if (isAccountMatch(b.conta)) {
      // Se BANKID for 748 (Sicredi), evita casar por acidente com conta BB
      const normName = normalizeText(b.nome);
      if (cleanBankCode === '748' && !normName.includes('SICREDI')) continue;
      if (cleanBankCode === '1' && !normName.includes('BB') && !normName.includes('BRASIL')) continue;
      return b;
    }
  }

  // Fallback pela tabela conhecida do PRD (ex: BB Cen sem número de conta preenchido no DB)
  const known = KNOWN_ACCOUNTS.find((k) => {
    if (cleanBankCode && k.bankCode !== cleanBankCode) return false;
    return cleanAcct === k.acctAlnum || (cleanAcct.length > k.acctAlnum.length && cleanAcct.endsWith(k.acctAlnum));
  });
  if (known) {
    const byName = banksList.find((b) => normalizeText(b.nome) === normalizeText(known.nomePadrao));
    if (byName) return byName;
    return { id: null, nome: known.nomePadrao, conta: known.acctAlnum, agencia: known.agenciaEsperada, _inferredFromPrd: true };
  }

  return null;
}

export function isRendeFacilLine(name, memo) {
  const txt = normalizeText(`${name || ''} ${memo || ''}`);
  return /\bBB\s+RENDE\s+FACIL\b/.test(txt) || /\bRENDE\s+FACIL\b/.test(txt);
}

export function isBalanceOrFutureLine(name, memo) {
  const txt = normalizeText(`${name || ''} ${memo || ''}`);
  return /^(SALDO\s+(ANTERIOR|DO\s+DIA|ATUAL|APROVISIONADO)|LANCAMENTOS?\s+FUTUROS?)\b/.test(txt);
}

export function isPixRejeitadoLine(name, memo) {
  const txt = normalizeText(`${name || ''} ${memo || ''}`);
  return /\bPIX\s*[-–]?\s*REJEITADO\b/.test(txt) || /\bERRO\.?\s*PIX\s+NAO\s+EFETUADO\b/.test(txt);
}

/**
 * Faz o parse completo de um extrato OFX (Buffer ou string).
 */
export function parseOfxExtrato(input, banksList = []) {
  const text = decodeOfxBuffer(input);
  if (!isOfxContent(text)) {
    throw new Error('Arquivo não reconhecido como extrato OFX válido (cabeçalho OFXHEADER/<OFX> ausente).');
  }

  const bankId = readTag(text, 'BANKID');
  const acctId = readTag(text, 'ACCTID');
  const acctType = readTag(text, 'ACCTTYPE');
  const dtStart = parseOfxDate(readTag(text, 'DTSTART'));
  const dtEnd = parseOfxDate(readTag(text, 'DTEND'));

  const ledgerBlock = (text.match(/<LEDGERBAL>([\s\S]*?)<\/LEDGERBAL>/i) || [])[1] || '';
  const saldoFinalOfx = ledgerBlock ? parseOfxAmount(readTag(ledgerBlock, 'BALAMT')) : null;
  const saldoFinalData = ledgerBlock ? parseOfxDate(readTag(ledgerBlock, 'DTASOF')) : dtEnd;

  const contaSistema = matchBankAccount(bankId, acctId, banksList);
  const trnMatches = [...text.matchAll(/<STMTTRN>([\s\S]*?)<\/STMTTRN>/gi)];

  const todasLinhas = [];
  const movimentos = [];
  const ignoradosRendeFacil = [];
  const ignoradosSaldoFuturo = [];

  let ordem = 0;
  for (let i = 0; i < trnMatches.length; i++) {
    const block = trnMatches[i][1];
    const trnType = readTag(block, 'TRNTYPE').toUpperCase();
    const data = parseOfxDate(readTag(block, 'DTPOSTED'));
    const valor = parseOfxAmount(readTag(block, 'TRNAMT'));
    const fitid = readTag(block, 'FITID');
    const checknum = readTag(block, 'CHECKNUM');
    const name = readTag(block, 'NAME');
    const memo = readTag(block, 'MEMO');
    const textoBanco = [name, memo].filter(Boolean).join(' — ').replace(/\s+/g, ' ').trim();
    const cpfCnpj = extractCpfCnpjFromBankText(`${name} ${memo}`);
    const direcao = valor >= 0 ? 'CREDITO' : 'DEBITO';
    const valorAbs = Math.round(Math.abs(valor) * 100) / 100;

    const item = {
      indiceOfx: i + 1,
      ordemExtrato: null,
      data,
      valor,
      valorAbs,
      direcao,
      trnType,
      fitid,
      checknum,
      name,
      memo,
      textoBanco,
      cpfCnpj,
      isRendeFacil: isRendeFacilLine(name, memo),
      isSaldoOuFuturo: isBalanceOrFutureLine(name, memo),
      isPixRejeitado: isPixRejeitadoLine(name, memo),
      parPixRejeitadoFitid: null,
    };
    todasLinhas.push(item);

    if (item.isRendeFacil) {
      ignoradosRendeFacil.push(item);
      continue;
    }
    if (item.isSaldoOuFuturo || valorAbs === 0) {
      ignoradosSaldoFuturo.push(item);
      continue;
    }

    ordem += 1;
    item.ordemExtrato = ordem;
    movimentos.push(item);
  }

  // Pareia cada "Pix - Rejeitado" com o respectivo "Pix - Enviado" de mesma data e mesmo valor
  const usadosRejeicao = new Set();
  const paresPixRejeitado = [];
  for (const rej of movimentos) {
    if (!rej.isPixRejeitado) continue;
    const envio = movimentos.find(
      (m) =>
        !m.isPixRejeitado &&
        !usadosRejeicao.has(m.fitid || m.indiceOfx) &&
        m.direcao === 'DEBITO' &&
        m.data === rej.data &&
        Math.abs(m.valorAbs - rej.valorAbs) < 0.01 &&
        /\bPIX\b/i.test(m.textoBanco)
    );
    if (envio) {
      usadosRejeicao.add(envio.fitid || envio.indiceOfx);
      rej.parPixRejeitadoFitid = envio.fitid || String(envio.indiceOfx);
      envio.parPixRejeitadoFitid = rej.fitid || String(rej.indiceOfx);
      paresPixRejeitado.push({ envio, rejeicao: rej });
    }
  }

  const totalCreditos = Math.round(movimentos.filter((m) => m.valor > 0).reduce((a, b) => a + b.valor, 0) * 100) / 100;
  const totalDebitos = Math.round(movimentos.filter((m) => m.valor < 0).reduce((a, b) => a + b.valorAbs, 0) * 100) / 100;
  const movimentoLiquido = Math.round((totalCreditos - totalDebitos) * 100) / 100;
  const rendeFacilLiquido = Math.round(ignoradosRendeFacil.reduce((a, b) => a + b.valor, 0) * 100) / 100;

  return {
    formato: 'OFX',
    bankId,
    acctId,
    acctType,
    contaSistema,
    periodo: { inicio: dtStart, fim: dtEnd },
    saldoFinalOfx,
    saldoFinalData,
    resumo: {
      totalLinhasOfx: todasLinhas.length,
      totalMovimentosReais: movimentos.length,
      totalRendeFacilIgnorados: ignoradosRendeFacil.length,
      totalSaldoFuturoIgnorados: ignoradosSaldoFuturo.length,
      totalParesPixRejeitado: paresPixRejeitado.length,
      totalCreditos,
      totalDebitos,
      movimentoLiquido,
      rendeFacilLiquido,
    },
    movimentos,
    ignoradosRendeFacil,
    ignoradosSaldoFuturo,
    paresPixRejeitado,
  };
}
