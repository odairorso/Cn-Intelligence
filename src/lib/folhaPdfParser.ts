import type { ContaContabil, Supplier } from '../types';
import { normalizeSupplierName, stripAccents } from './utils';

export interface FolhaPdfItem {
  codigo: string;
  nome: string;
  identidade?: string;
  valor: number;
}

export interface FolhaPdfParsed {
  empresaPdf: string;
  cnpj?: string;
  calculo: string;
  competencia: string;
  totalInformado: number | null;
  somaItens: number;
  confereTotal: boolean;
  itens: FolhaPdfItem[];
}

function parseBrMoney(raw: string): number {
  const cleaned = String(raw || '').trim().replace(/\./g, '').replace(',', '.');
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : NaN;
}

/**
 * Reconstrói linhas visuais a partir dos itens posicionais (X, Y) do pdfjs-dist,
 * garantindo que colunas (Código, Nome, Identidade, Valor) fiquem na mesma linha.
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

const IGNORED_LINE_RE = /^(RELA[ÇC][ÃA]O|C[ÓO]DIGO\s+NOME|EMPRESA:|CNPJ:|C[ÁA]LCULO:|COMPET[ÊE]NCIA:|P[ÁA]GINA:|EMISS[ÃA]O:|HORAS:|EMPREGADOS\b|ESTAGI[ÁA]RIOS:|CONTRIBUINTES:|TOTAL DA EMPRESA|SISTEMA LICENCIADO|NAVIRAI,|RESPONS[ÁA]VEL)/i;

// Padrão: <código> <nome em letras> [identidade opcional] <valor 1.234,56>
const EMPLOYEE_LINE_RE = /^(\d{1,6})\s+([A-ZÀ-Ÿa-zà-ÿ][A-ZÀ-Ÿa-zà-ÿ\s'.\-/]+?)\s+(?:([0-9][0-9.\-/A-Za-z]{2,18})\s+)?(\d{1,3}(?:\.\d{3})*,\d{2})$/;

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
  let totalInformado: number | null = null;
  const itens: FolhaPdfItem[] = [];

  for (const line of lines) {
    if (!empresaPdf) {
      const mEmp = line.match(/Empresa:\s*(.+?)(?:\s+P[áa]gina:|$)/i);
      if (mEmp) empresaPdf = mEmp[1].trim();
    }
    if (!cnpj) {
      const mCnpj = line.match(/CNPJ:\s*([\d./\-]+)/i);
      if (mCnpj) cnpj = mCnpj[1].trim();
    }
    if (!calculo) {
      const mCalc = line.match(/C[áa]lculo:\s*(.+?)(?:\s+Horas:|$)/i);
      if (mCalc) calculo = mCalc[1].trim();
    }
    if (!competencia) {
      const mComp = line.match(/Compet[êe]ncia:\s*(\d{2}\/\d{4})/i);
      if (mComp) competencia = mComp[1].trim();
    }
    const mTot = line.match(/Total da Empresa:\s*(\d{1,3}(?:\.\d{3})*,\d{2})/i);
    if (mTot) {
      const parsedTot = parseBrMoney(mTot[1]);
      if (Number.isFinite(parsedTot)) totalInformado = parsedTot;
      continue;
    }

    if (IGNORED_LINE_RE.test(line)) continue;

    const match = line.match(EMPLOYEE_LINE_RE);
    if (!match) continue;

    const codigo = match[1].trim();
    const nome = match[2].replace(/\s+/g, ' ').trim().toUpperCase();
    const identidade = match[3] ? match[3].trim() : undefined;
    const valor = parseBrMoney(match[4]);

    if (!nome || nome.length < 3 || !Number.isFinite(valor) || valor <= 0) continue;

    itens.push({ codigo, nome, identidade, valor });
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
  const despesas = contas.filter((c) => c.ativo !== false && (String(c.tipo).toUpperCase() === 'DESPESA' || String(c.codigo).startsWith('3')));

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
