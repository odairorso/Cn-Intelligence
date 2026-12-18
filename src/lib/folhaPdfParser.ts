import type { ContaContabil, Supplier } from '../types';
import { normalizeSupplierName, stripAccents } from './utils';

export interface FolhaPdfItem {
  codigo: string;
  nome: string;
  identidade?: string;
  cpf?: string;
  obs?: string;
  vencimento?: string; // YYYY-MM-DD (usado em recibos individuais de férias com datas diferentes)
  valor: number;
}

export interface FolhaPdfParsed {
  empresaPdf: string;
  cnpj?: string;
  calculo: string;
  competencia: string;
  vencimentoSugerido?: string; // YYYY-MM-DD
  statusSugerido?: 'PAGO' | 'PENDENTE';
  bancoSugerido?: string;
  totalInformado: number | null;
  somaItens: number;
  confereTotal: boolean;
  itens: FolhaPdfItem[];
}

function parseBrMoney(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.round(raw * 100) / 100 : NaN;
  }
  const str = String(raw || '')
    .replace(/R\$/gi, '')
    .replace(/\s+/g, '')
    .trim();
  if (!str) return NaN;
  let normalized = str;
  if (str.includes(',') && str.includes('.')) {
    normalized = str.replace(/\./g, '').replace(',', '.');
  } else if (str.includes(',')) {
    normalized = str.replace(',', '.');
  }
  const n = Number(normalized);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}

function parseBrDateToIso(text: string): string | undefined {
  const m = String(text || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (!m) return undefined;
  const [, dd, mm, yyyy] = m;
  const d = Number(dd);
  const mo = Number(mm);
  const y = Number(yyyy);
  if (d < 1 || d > 31 || mo < 1 || mo > 12 || y < 2000 || y > 2100) return undefined;
  return `${yyyy}-${mm}-${dd}`;
}

function extractTitleMetadata(line: string): {
  empresa?: string;
  calculo?: string;
  competencia?: string;
  vencimentoSugerido?: string;
} {
  const clean = String(line || '').replace(/\s+/g, ' ').trim();
  const norm = stripAccents(clean).toUpperCase();
  if (!clean) return {};

  const result: { empresa?: string; calculo?: string; competencia?: string; vencimentoSugerido?: string } = {};

  if (norm.includes('FACEMS')) result.empresa = 'FACEMS';
  else if (norm.includes('ITAQUIRAI')) result.empresa = 'ITAQUIRAI';
  else if (norm.includes('UNOPAR')) result.empresa = 'UNOPAR';
  else if (norm.includes('INFANTIL') || /\bCEI\b/.test(norm)) result.empresa = 'CEI';
  else if (norm.includes('COLEGIO NAVIRAI') || /\bCN\b/.test(norm)) result.empresa = 'CN';

  const venc = parseBrDateToIso(clean);
  if (venc) {
    result.vencimentoSugerido = venc;
    result.competencia = `${venc.slice(5, 7)}/${venc.slice(0, 4)}`;
  }

  if (norm.includes('13') || norm.includes('DECIMO')) {
    const m13 = clean.match(/(\d+[ªºo.]?\s*PARCELA\s*13[ºªo.]?\s*SAL[ÁA]RIO|13[ºªo.]?\s*(?:INTEGRAL|SAL[ÁA]RIO|PARCELA)[^\d]*)/i);
    result.calculo = m13 ? m13[1].trim() : '13º Salário';
  } else if (norm.includes('FERIAS')) {
    result.calculo = 'Férias';
  } else if (norm.includes('ADIANT') || norm.includes('VALE')) {
    result.calculo = 'Adiantamento Salarial';
  } else if (norm.includes('FOLHA') || norm.includes('SALARIO') || norm.includes('LIQUIDO')) {
    result.calculo = 'Folha de Pagamento';
  }

  return result;
}

/**
 * Reconstrói linhas visuais a partir dos itens posicionais (X, Y) do pdfjs-dist,
 * garantindo que colunas (Código, Nome, Identidade/CPF, Banco, Valor) fiquem na mesma linha.
 */
export function reconstructPdfLinesFromItems(
  items: Array<{ str?: string; transform?: number[] }>
): string[] {
  const rows: Array<{ y: number; parts: Array<{ x: number; text: string }> }> = [];

  for (const item of items) {
    const text = String(item.str || '').trim();
    if (!text) continue;
    const x = Array.isArray(item.transform) ? Number(item.transform[4] || 0) : 0;
    const y = Array.isArray(item.transform) ? Number(item.transform[5] || 0) : 0;

    let row = rows.find((r) => Math.abs(r.y - y) <= 2.5);
    if (!row) {
      row = { y, parts: [] };
      rows.push(row);
    }
    row.parts.push({ x, text });
  }

  // No PDF, Y cresce de baixo para cima -> ordenar decrescente em Y e crescente em X
  rows.sort((a, b) => b.y - a.y);

  return rows.map((r) => {
    r.parts.sort((a, b) => a.x - b.x);
    return r.parts.map((p) => p.text).join(' ').replace(/\s+/g, ' ').trim();
  });
}

const IGNORED_LINE_RE =
  /^(RELA[ÇC][ÃA]O|C[ÓO]DIGO\s+NOME|NOME\s+(?:BANCO|CPF|AG[ÊE]NCIA|LIQ|LQ|VALOR)|EMPRESA:|CNPJ:|C[ÁA]LCULO:|COMPET[ÊE]NCIA:|P[ÁA]GINA:|EMISS[ÃA]O:|HORAS:|EMPREGADOS\b|ESTAGI[ÁA]RIOS:|CONTRIBUINTES:|TOTAL DA EMPRESA|TOTAL\b|SISTEMA LICENCIADO|NAVIRAI,|RESPONS[ÁA]VEL)/i;

// Padrão 1 (Batistote / Domínio): <código> <nome em letras> [identidade opcional] <valor 1.234,56>
const DOMINIO_LINE_RE =
  /^(\d{1,6})\s+([A-ZÀ-Ÿa-zà-ÿ][A-ZÀ-Ÿa-zà-ÿ\s'.\-/]+?)\s+(?:([0-9][0-9.\-/A-Za-z]{2,18})\s+)?(\d{1,3}(?:\.\d{3})*,\d{2})$/;

// Padrão 2 (Planilha FACEMS/Contadores exportada em PDF):
// [1|2|##] <NOME> [BANCO] [CPF] [AGENCIA] [CONTA] R$ 1.262,85 [OBS]
const SPREADSHEET_PDF_LINE_RE =
  /^(?:(\d{1,4}|#+)\s+)?([A-ZÀ-Ÿa-zà-ÿ][A-ZÀ-Ÿa-zà-ÿ\s'.\-]{3,}?)\s+(?:(?:BB|BRADESCO|SICREDI|ITAU|ITAÚ|CAIXA|CEF|SANTANDER|SICOOB|NUBANK|INTER|PIX|C6|BTG|BANCO\s+DO\s+BRASIL)\s+)?(?:(\d{3}\.?\d{3}\.?\d{3}-?\d{2})\s+)?(?:[0-9]{3,5}-?[0-9Xx]?\s+)?(?:[0-9.]{3,12}-?[0-9Xx]\s+)?R\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})(?:\s+([A-ZÀ-Ÿa-zà-ÿ0-9\s.\-/]{2,40}))?$/i;

// Padrão 3 (Relatório Folha Pagamentos — Banco do Brasil):
// 1 Adriana Neves Dos Santos de So 005.743.511-16 3933-0 / 19537-5 Pago Salário R$ 1.166,45
const BB_FOLHA_LINE_RE =
  /^(\d{1,4})\s+([A-ZÀ-Ÿa-zà-ÿ][A-ZÀ-Ÿa-zà-ÿ\s'.\-]{3,}?)\s+(\d{3}\.\d{3}\.\d{3}-\d{2})\s+[0-9Xx.\-]+\s*\/\s*[0-9Xx.\-]+\s+(?:Pago|Pendente|Agendado|Processad\w+|Efetivad\w+|Devolvid\w+|Creditad\w+)\s+.*R\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})$/i;

const BANK_STOPWORDS = new Set(['BB', 'PIX', 'CEF', 'SICREDI', 'BRADESCO', 'ITAU', 'CAIXA', 'SANTANDER', 'SICOOB']);

function cleanNameFromBankSuffix(rawName: string): string {
  const tokens = rawName.replace(/\s+/g, ' ').trim().split(' ');
  while (tokens.length > 1 && BANK_STOPWORDS.has(stripAccents(tokens[tokens.length - 1]).toUpperCase())) {
    tokens.pop();
  }
  return tokens.join(' ').trim().toUpperCase();
}

export function parseFolhaLiquidosText(rawText: string): FolhaPdfParsed {
  const lines = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  let empresaPdf = '';
  let cnpj = '';
  let calculo = '';
  let competencia = '';
  let vencimentoSugerido: string | undefined;
  let statusSugerido: 'PAGO' | 'PENDENTE' | undefined;
  let bancoSugerido: string | undefined;
  let totalInformado: number | null = null;
  const itens: FolhaPdfItem[] = [];
  let inSpreadsheetTable = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Metadados estilo Domínio (sempre têm prioridade sobre inferência de título)
    const mEmp = line.match(/^Empresa:\s*(.+?)(?:\s+P[áa]gina:|$)/i);
    if (mEmp) empresaPdf = mEmp[1].trim();

    const mCnpj = line.match(/^CNPJ:\s*([\d./\-]+)/i);
    if (mCnpj) cnpj = mCnpj[1].trim();

    const mCalc = line.match(/^C[áa]lculo:\s*(.+?)(?:\s+Horas:|$)/i);
    if (mCalc) calculo = mCalc[1].trim();

    const mComp = line.match(/^Compet[êe]ncia:\s*(\d{2}\/\d{4})/i);
    if (mComp) competencia = mComp[1].trim();

    // Metadados estilo Banco do Brasil ("Nome da Folha: 1/3 Ferias Cei", "Data Pagamento: 16/12/2026", "Valor Total: R$ 9.358,53")
    const mBbNome = line.match(/Nome\s+da\s+Folha:\s*(.+)$/i);
    if (mBbNome && mBbNome[1].trim()) {
      calculo = mBbNome[1].trim();
      const normFolha = stripAccents(calculo).toUpperCase();
      if (/\bCEI\b/.test(normFolha)) {
        empresaPdf = 'CEI';
        bancoSugerido = 'BB Cei';
      } else if (normFolha.includes('FACEMS')) {
        empresaPdf = 'FACEMS';
        bancoSugerido = 'BB FACEMS';
      } else if (normFolha.includes('UNOPAR')) {
        empresaPdf = 'UNOPAR';
        bancoSugerido = 'BB UNOPAR';
      } else if (/\bCEN\b/.test(normFolha)) {
        bancoSugerido = 'BB Cen';
      }
    }
    if (/Situa[çc][ãa]o:\s*(?:Processada|Efetivada|Paga)/i.test(line)) {
      statusSugerido = 'PAGO';
    }
    const mBbData = line.match(/Data\s+Pagamento:\s*(\d{2}\/\d{2}\/\d{4})/i);
    if (mBbData) {
      const iso = parseBrDateToIso(mBbData[1]);
      if (iso) {
        vencimentoSugerido = iso;
        if (!competencia) competencia = `${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
      }
    }
    const mBbTotal = line.match(/Valor\s+Total:\s*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/i);
    if (mBbTotal) {
      const parsedTot = parseBrMoney(mBbTotal[1]);
      if (Number.isFinite(parsedTot)) totalInformado = parsedTot;
    }

    // Metadados estilo título de planilha (ex: "FACEMS 2ª PARCELA 13º SALÁRIO PAGAR ATÉ 18/12/2026")
    if (itens.length === 0 && !/^RELA[ÇC][ÃA]O\s+GERAL\s+DOS\s+L[ÍI]QUIDOS/i.test(line)) {
      const meta = extractTitleMetadata(line);
      if (!empresaPdf && meta.empresa) empresaPdf = meta.empresa;
      if (!calculo && meta.calculo) calculo = meta.calculo;
      if (!competencia && meta.competencia) competencia = meta.competencia;
      if (!vencimentoSugerido && meta.vencimentoSugerido) vencimentoSugerido = meta.vencimentoSugerido;
    }

    if (/^NOME\s+.*(?:LIQ|LQ|VALOR|SAL[ÁA]RIO)/i.test(stripAccents(line))) {
      inSpreadsheetTable = true;
      continue;
    }

    // Total Domínio
    const mTotDom = line.match(/Total da Empresa:\s*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/i);
    if (mTotDom) {
      const parsedTot = parseBrMoney(mTotDom[1]);
      if (Number.isFinite(parsedTot)) totalInformado = parsedTot;
      continue;
    }

    // Total Planilha (ex: "TOTAL FACEMS ANHANGUERA MATRIZ R$ 7.491,41")
    const mTotPlan = line.match(/^TOTAL\b.*?(?:R\$\s*)(\d{1,3}(?:\.\d{3})*,\d{2})/i)
      || (inSpreadsheetTable ? line.match(/^TOTAL\b.*?(\d{1,3}(?:\.\d{3})*,\d{2})\s*$/i) : null);
    if (mTotPlan) {
      const parsedTot = parseBrMoney(mTotPlan[1]);
      if (Number.isFinite(parsedTot)) totalInformado = parsedTot;
      // Em arquivos "PLANILHA + RECIBOS" (PDF único), depois da linha TOTAL vêm recibos individuais: paramos aqui.
      if (itens.length > 0 && inSpreadsheetTable) break;
      continue;
    }

    if (IGNORED_LINE_RE.test(line)) continue;

    // 1. Tenta formato Domínio/Batistote
    const mDom = line.match(DOMINIO_LINE_RE);
    if (mDom) {
      const codigo = mDom[1].trim();
      const nome = cleanNameFromBankSuffix(mDom[2]);
      const identidade = mDom[3] ? mDom[3].trim() : undefined;
      const valor = parseBrMoney(mDom[4]);
      if (nome.length >= 3 && Number.isFinite(valor) && valor > 0) {
        itens.push({ codigo, nome, identidade, valor });
        continue;
      }
    }

    // 2. Tenta formato Banco do Brasil (Relatório Folha Pagamentos)
    const mBb = line.match(BB_FOLHA_LINE_RE);
    if (mBb) {
      const codigo = mBb[1].trim();
      const nome = cleanNameFromBankSuffix(mBb[2]);
      const cpf = mBb[3].trim();
      const valor = parseBrMoney(mBb[4]);
      if (nome.length >= 3 && Number.isFinite(valor) && valor > 0) {
        itens.push({ codigo, nome, cpf, valor });
        continue;
      }
    }

    // 3. Tenta formato Planilha em PDF (com R$)
    const mPlan = line.match(SPREADSHEET_PDF_LINE_RE);
    if (mPlan) {
      const rawCod = (mPlan[1] || '').replace(/#+/, '').trim();
      const codigo = rawCod || String(itens.length + 1);
      const nome = cleanNameFromBankSuffix(mPlan[2]);
      const cpf = mPlan[3] ? mPlan[3].trim() : undefined;
      const valor = parseBrMoney(mPlan[4]);
      const obs = mPlan[5] ? mPlan[5].trim() : undefined;
      if (nome.length >= 3 && !/^TOTAL\b/i.test(nome) && Number.isFinite(valor) && valor > 0) {
        itens.push({ codigo, nome, cpf, obs, valor });
      }
    }
  }

  // Fallback específico para "AVISO E RECIBO DE FÉRIAS" individual (1 funcionário por PDF ou por página)
  if (itens.length === 0 && /AVISO\s+E\s+RECIBO\s+DE\s+F[ÉE]RIAS|RECIBO\s+DE\s+F[ÉE]RIAS/i.test(rawText)) {
    return parseReciboFeriasText(lines, rawText);
  }

  const somaCentavos = itens.reduce((acc, it) => acc + Math.round(it.valor * 100), 0);
  const somaItens = somaCentavos / 100;
  const confereTotal =
    totalInformado !== null
      ? Math.abs(somaItens - totalInformado) < 0.01
      : itens.length > 0;

  return {
    empresaPdf,
    cnpj: cnpj || undefined,
    calculo,
    competencia,
    vencimentoSugerido,
    statusSugerido,
    bancoSugerido,
    totalInformado,
    somaItens,
    confereTotal,
    itens,
  };
}

/**
 * Lê "AVISO E RECIBO DE FÉRIAS" (Domínio / Batistote e modelos equivalentes),
 * suportando tanto 1 recibo por PDF quanto múltiplos recibos concatenados no mesmo arquivo.
 */
function parseReciboFeriasText(lines: string[], rawText: string): FolhaPdfParsed {
  // Divide em blocos caso haja vários recibos de férias no mesmo PDF
  const chunks = String(rawText || '')
    .split(/(?=AVISO\s+E\s+RECIBO\s+DE\s+F[ÉE]RIAS)/i)
    .map((c) => c.trim())
    .filter((c) => /RECIBO\s+DE\s+F[ÉE]RIAS|TOTAL\s+L[ÍI]QUIDO/i.test(c));

  const blocks = chunks.length > 0 ? chunks : [lines.join('\n')];

  let empresaPdf = '';
  let cnpj = '';
  let competencia = '';
  let vencimentoSugerido: string | undefined;
  const itens: FolhaPdfItem[] = [];

  for (let idx = 0; idx < blocks.length; idx++) {
    const block = blocks[idx];
    const blockLines = block
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n')
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter(Boolean);

    // 1. Empresa ("Recebi da firma CENTRO EDUCACIONAL DE ITAQUIRAI LTDA, ...")
    if (!empresaPdf) {
      const mEmp = block.match(/Recebi\s+da\s+firma\s+([A-ZÀ-Ÿ0-9\s.&\-/]+?)(?:,\s*estabelecida|\s+CNPJ|\n)/i);
      if (mEmp) empresaPdf = mEmp[1].replace(/\s+/g, ' ').trim();
    }
    if (!cnpj) {
      const mCnpj = block.match(/CNPJ:\s*([\d./\-]+)/i);
      if (mCnpj) cnpj = mCnpj[1].trim();
    }

    // 2. Valor líquido ("TOTAL LIQUIDO: 1.459,55 P" ou "importância de R$ 1.459,55")
    let valor = NaN;
    const mLiq = block.match(/TOTAL\s+L[ÍI]QUIDO:\s*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})/i);
    if (mLiq) {
      valor = parseBrMoney(mLiq[1]);
    } else {
      const mImp = block.match(/import[âa]ncia(?:\s+l[íi]quida)?\s+de\s+R\$\s*(\d{1,3}(?:\.\d{3})*,\d{2})/i);
      if (mImp) valor = parseBrMoney(mImp[1]);
    }
    if (!Number.isFinite(valor) || valor <= 0) continue;

    // 3. Nome do empregado
    let nome = '';
    for (let i = 0; i < blockLines.length; i++) {
      if (/^Nome\s+do\s+empregado/i.test(blockLines[i]) && blockLines[i + 1]) {
        // Linha seguinte normalmente vem "VALDENIRA CARMINATTI DA SILVA 54768 00008"
        const cand = blockLines[i + 1]
          .replace(/\s+\d{3,10}(?:\s+\d{2,8})?\s*$/, '')
          .trim();
        if (cand.length >= 4 && !/^PER[ÍI]ODOS/i.test(cand)) {
          nome = cand.toUpperCase();
          break;
        }
      }
    }
    // Fallback: linha de assinatura após "ITAQUIRAI" / antes de "CENTRO EDUCACIONAL" ou linha isolada em maiúsculas
    if (!nome) {
      for (const l of blockLines) {
        const mSig = l.match(/^([A-ZÀ-Ÿ][A-ZÀ-Ÿ\s'.\-]{5,}?)\s+(?:CENTRO\s+EDUCACIONAL|COLEGIO\s+NAVIRAI|FACULDADE|FACEMS|UNOPAR)/);
        if (mSig) {
          nome = mSig[1].trim().toUpperCase();
          break;
        }
      }
    }
    if (!nome) {
      // Último recurso: última linha composta apenas por letras maiúsculas (assinatura do recibo)
      for (let i = blockLines.length - 1; i >= 0; i--) {
        const l = blockLines[i];
        if (
          /^[A-ZÀ-Ÿ][A-ZÀ-Ÿ\s'.\-]{6,}$/.test(l) &&
          !/^(AVISO|NOTIFICA|PER[ÍI]ODOS|BASE PARA|PROVENTOS|RECIBO|CIENTE|ITAQUIRAI|NAVIRAI|TOTAL)/.test(l) &&
          !l.includes('LTDA')
        ) {
          nome = l.trim().toUpperCase();
          break;
        }
      }
    }
    if (!nome || nome.length < 3) continue;

    // 4. Período de Gozo (ex: "21/12/2026 A 04/01/2027 = 15 Dias")
    const mGozo = block.match(/(\d{2}\/\d{2}\/\d{4}\s+A\s+\d{2}\/\d{2}\/\d{4}\s*=\s*\d+\s*Dias)/i);
    const obs = mGozo ? mGozo[1].replace(/\s+/g, ' ').trim() : undefined;

    // 5. Data do Recibo (a ÚLTIMA ocorrência de "Data: DD/MM/AAAA" é a data do pagamento/recibo; a 1ª é a do aviso prévio)
    const dataMatches = [...block.matchAll(/Data:\s*(\d{2}\/\d{2}\/\d{4})/gi)];
    const lastDateStr = dataMatches.length > 0 ? dataMatches[dataMatches.length - 1][1] : undefined;
    const itemVenc = lastDateStr ? parseBrDateToIso(lastDateStr) : undefined;

    if (!vencimentoSugerido && itemVenc) {
      vencimentoSugerido = itemVenc;
      competencia = `${itemVenc.slice(5, 7)}/${itemVenc.slice(0, 4)}`;
    }

    itens.push({
      codigo: String(idx + 1),
      nome,
      obs,
      vencimento: itemVenc,
      valor,
    });
  }

  const somaCentavos = itens.reduce((acc, it) => acc + Math.round(it.valor * 100), 0);
  const somaItens = somaCentavos / 100;

  return {
    empresaPdf,
    cnpj: cnpj || undefined,
    calculo: 'Férias',
    competencia,
    vencimentoSugerido,
    totalInformado: somaItens > 0 ? somaItens : null,
    somaItens,
    confereTotal: itens.length > 0,
    itens,
  };
}

/**
 * Lê planilhas de folha de pagamento em formato matriz (Excel .xlsx ou .csv),
 * como as planilhas enviadas por contadores ("NOME | BANCO | CPF | AGÊNCIA | CONTA | LIQUIDO / LQ FÉRIAS | OBS").
 */
export function parseFolhaSpreadsheetMatrix(matrix: unknown[][]): FolhaPdfParsed {
  let empresaPdf = '';
  let calculo = '';
  let competencia = '';
  let vencimentoSugerido: string | undefined;
  let statusSugerido: 'PAGO' | 'PENDENTE' | undefined;
  let bancoSugerido: string | undefined;
  let totalInformado: number | null = null;
  const itens: FolhaPdfItem[] = [];

  if (!Array.isArray(matrix) || matrix.length === 0) {
    return {
      empresaPdf,
      calculo,
      competencia,
      totalInformado: null,
      somaItens: 0,
      confereTotal: false,
      itens: [],
    };
  }

  let headerRowIdx = -1;
  let colNome = -1;
  let colValor = -1;
  let colCpf = -1;
  let colCodigo = -1;
  let colObs = -1;

  // 1. Localiza cabeçalho e coleta metadados das linhas anteriores
  for (let r = 0; r < Math.min(matrix.length, 15); r++) {
    const row = Array.isArray(matrix[r]) ? matrix[r] : [];
    const cellsNorm = row.map((c) => stripAccents(String(c ?? '')).toUpperCase().replace(/\s+/g, ' ').trim());

    const nomeIdx = cellsNorm.findIndex((c) => c === 'NOME' || c.includes('EMPREGADO') || c.includes('FUNCIONARIO') || c.includes('COLABORADOR'));
    const valorIdx = cellsNorm.findIndex(
      (c) =>
        c.includes('LIQUID') ||
        c.includes('LIQUL') ||
        /\bLQ\b/.test(c) ||
        c === 'VALOR' ||
        c.includes('VALOR LIQUIDO') ||
        c.includes('A PAGAR') ||
        c.includes('SALARIO')
    );

    if (nomeIdx >= 0 && valorIdx >= 0) {
      headerRowIdx = r;
      colNome = nomeIdx;
      colValor = valorIdx;
      colCpf = cellsNorm.findIndex((c) => c === 'CPF' || c.includes('CPF') || c.includes('IDENTIDADE'));
      colObs = cellsNorm.findIndex((c) => c === 'OBS' || c.includes('OBSERV') || c.includes('SETOR') || c.includes('LOTACAO'));
      colCodigo = cellsNorm.findIndex((c) => c === 'COD' || c === 'CODIGO' || c === 'MATRICULA' || c === '#');
      break;
    }

    // Linha de título antes do cabeçalho
    const joined = row
      .map((c) => String(c ?? '').trim())
      .filter(Boolean)
      .join(' ');
    if (joined) {
      const meta = extractTitleMetadata(joined);
      if (!empresaPdf && meta.empresa) empresaPdf = meta.empresa;
      if (!calculo && meta.calculo) calculo = meta.calculo;
      if (!competencia && meta.competencia) competencia = meta.competencia;
      if (!vencimentoSugerido && meta.vencimentoSugerido) vencimentoSugerido = meta.vencimentoSugerido;
    }
  }

  if (headerRowIdx < 0 || colNome < 0 || colValor < 0) {
    // Fallback: transforma em texto linha-a-linha e tenta o parser de texto
    const textFallback = matrix
      .map((row) => (Array.isArray(row) ? row.map((c) => String(c ?? '').trim()).filter(Boolean).join(' ') : ''))
      .filter(Boolean)
      .join('\n');
    return parseFolhaLiquidosText(textFallback);
  }

  // 2. Percorre linhas de dados após o cabeçalho
  for (let r = headerRowIdx + 1; r < matrix.length; r++) {
    const row = Array.isArray(matrix[r]) ? matrix[r] : [];
    const rowTextNorm = row
      .map((c) => stripAccents(String(c ?? '')).toUpperCase().trim())
      .filter(Boolean)
      .join(' ');

    if (!rowTextNorm) continue;

    // Linha de TOTAL
    if (/\bTOTAL\b/.test(rowTextNorm)) {
      const valCell = parseBrMoney(row[colValor]);
      if (Number.isFinite(valCell) && valCell > 0) {
        totalInformado = valCell;
      } else {
        for (const cell of row) {
          const parsed = parseBrMoney(cell);
          if (Number.isFinite(parsed) && parsed > 0) totalInformado = parsed;
        }
      }
      // Também aproveita para capturar nome da empresa se veio na linha TOTAL (ex: "TOTAL FACEMS ANHANGUERA MATRIZ")
      if (!empresaPdf) {
        const meta = extractTitleMetadata(rowTextNorm);
        if (meta.empresa) empresaPdf = meta.empresa;
      }
      continue;
    }

    const rawNome = String(row[colNome] ?? '').replace(/\s+/g, ' ').trim();
    const valor = parseBrMoney(row[colValor]);
    if (!rawNome || rawNome.length < 3 || !Number.isFinite(valor) || valor <= 0) continue;

    let codigo = '';
    if (colCodigo >= 0) {
      codigo = String(row[colCodigo] ?? '').replace(/#+/, '').trim();
    } else if (colNome > 0) {
      const prevCell = String(row[colNome - 1] ?? '').trim();
      if (/^\d{1,5}$/.test(prevCell)) codigo = prevCell;
    }
    if (!codigo) codigo = String(itens.length + 1);

    const cpf = colCpf >= 0 ? String(row[colCpf] ?? '').trim() || undefined : undefined;
    const obs = colObs >= 0 ? String(row[colObs] ?? '').trim() || undefined : undefined;

    itens.push({
      codigo,
      nome: rawNome.toUpperCase(),
      cpf,
      obs,
      valor,
    });
  }

  const somaCentavos = itens.reduce((acc, it) => acc + Math.round(it.valor * 100), 0);
  const somaItens = somaCentavos / 100;
  const confereTotal =
    totalInformado !== null
      ? Math.abs(somaItens - totalInformado) < 0.01
      : itens.length > 0;

  return {
    empresaPdf,
    calculo,
    competencia,
    vencimentoSugerido,
    statusSugerido,
    bancoSugerido,
    totalInformado,
    somaItens,
    confereTotal,
    itens,
  };
}

export function sugerirEmpresaFolha(empresaPdf: string, companyOptions: string[]): string {
  const normPdf = stripAccents(empresaPdf || '').toUpperCase();
  const opts = Array.isArray(companyOptions) && companyOptions.length > 0 ? companyOptions : ['CN'];

  const findOpt = (keyword: string) =>
    opts.find((o) => stripAccents(o).toUpperCase() === keyword) ||
    opts.find((o) => stripAccents(o).toUpperCase().includes(keyword));

  if (normPdf.includes('ITAQUIRAI')) return findOpt('ITAQUIRAI') || opts[0];
  if (normPdf.includes('FACEMS')) return findOpt('FACEMS') || opts[0];
  if (normPdf.includes('UNOPAR')) return findOpt('UNOPAR') || opts[0];
  if (normPdf.includes('INFANTIL') || /\bCEI\b/.test(normPdf)) return findOpt('CEI') || opts[0];
  if (normPdf.includes('COLEGIO NAVIRAI') || /\bCN\b/.test(normPdf)) return findOpt('CN') || opts[0];
  return opts[0];
}

export function sugerirContaContabilFolha(calculo: string, contas: ContaContabil[]): number | undefined {
  const norm = stripAccents(calculo || '').toUpperCase();
  const despesas = contas.filter(
    (c) => c.ativo !== false && (String(c.tipo).toUpperCase() === 'DESPESA' || String(c.codigo).startsWith('3'))
  );

  if (norm.includes('13') || norm.includes('DECIMO')) {
    const c13 = despesas.find((c) => stripAccents(c.nome).toUpperCase().includes('13'));
    if (c13) return c13.id;
  }
  if (norm.includes('FERIAS')) {
    const cFer = despesas.find((c) => stripAccents(c.nome).toUpperCase().includes('FERIAS'));
    if (cFer) return cFer.id;
  }
  if (norm.includes('ADIANT') || norm.includes('VALE')) {
    const cAd = despesas.find((c) => stripAccents(c.nome).toUpperCase().includes('ADIANT'));
    if (cAd) return cAd.id;
  }
  const cFolha =
    despesas.find((c) => String(c.codigo).trim() === '3.1') ||
    despesas.find((c) => stripAccents(c.nome).toUpperCase().includes('FOLHA'));
  return cFolha?.id;
}

export function matchSupplierForEmployee(
  employeeName: string,
  suppliers: Supplier[]
): Supplier | null {
  const target = normalizeSupplierName(employeeName);
  if (!target) return null;

  // 1. Match exato normalizado (sem acento/pontuação)
  for (const s of suppliers) {
    if (normalizeSupplierName(s.nome) === target) return s;
  }

  // 2. Match por prefixo (PDFs frequentemente truncam sobrenomes longos na borda da coluna)
  if (target.length >= 14) {
    for (const s of suppliers) {
      const sNorm = normalizeSupplierName(s.nome);
      if (sNorm.length >= 14 && (sNorm.startsWith(target) || target.startsWith(sNorm))) {
        return s;
      }
    }
  }

  return null;
}
