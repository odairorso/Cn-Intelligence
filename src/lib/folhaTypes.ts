export interface Segmento {
  id: string;
  nome: string;
  horasSemanais: number;
  percRepouso: number; // fraction, e.g. 1/6
  horasAtividade: number;
  valorHora: number;
  ajudaCusto: number;
}

export interface Professor {
  id: string;
  nome: string;
  cpf: string;
  dataAdmissao: string;
  dataDesligamento?: string;
  cargo?: string;
  salarioFixo?: number;
  horasSemanais?: number; // legacy
  segmentoHoras?: Record<string, number>; // segmentoId -> horas por semana
  valorHora?: number;
  ajudaCusto?: number;
  segmentoIds: string[];
  ativo: boolean;
  fichaCadastro?: any;
}

export interface Cargo {
  id: string;
  nome: string;
}

export interface Lancamento {
  id: string;
  professorId: string;
  segmentoId: string;
  competencia: string; // "2026-03"
  horasMensais: number;
  repouso: number;
  horasAtividade: number;
  totalHoras: number;
  ajudaCusto: number;
  totalPagar: number;
  status: 'aberto' | 'fechado';
}

export interface Fechamento {
  id: string;
  competencia: string;
  dataFechamento: string;
  observacao: string;
  totalGeral: number;
}

export type Competencia = string; // "2026-03"

// Calculation engine
export function calcularHorasMensais(horasSemanais: number): number {
  return horasSemanais * 4.5;
}

export function calcularRepouso(horasMensais: number, percRepouso: number): number {
  return horasMensais * percRepouso;
}

export function calcularTotalHoras(horasMensais: number, repouso: number, horasAtividade: number): number {
  return horasMensais + repouso + horasAtividade;
}

export function calcularTotalPagar(totalHoras: number, valorHora: number, ajudaCusto: number): number {
  return totalHoras * valorHora + ajudaCusto;
}

function calcularPercentualHA(segmento: Segmento): number {
  const baseMensal = calcularHorasMensais(Number(segmento.horasSemanais) || 0);
  if (baseMensal === 0) return 0;
  return (Number(segmento.horasAtividade) || 0) / baseMensal;
}

export function isEstagiaria(nome: string): boolean {
  const n = String(nome || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return n.includes('estagiaria');
}

export function isMonitora(nome: string): boolean {
  const n = String(nome || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return n.includes('monitora');
}

export function getMonitoraValor(professor: Professor, segmento: Segmento): number {
  const raw = professor.segmentoHoras?.[segmento.id];
  const informado = raw !== undefined && raw !== null && String(raw).trim() !== '' && !isNaN(Number(raw));
  if (informado) {
    const val = Number(raw);
    // 0 h explícito = nada a pagar: sem este caso o valor caía no default do
    // segmento (R$ 1.619) — item 20 da auditoria.
    if (val === 0) return 0;
    // Se informou horas semanais (ex: <= 12 horas, como 4h em uma escala base de 8h), calcula proporcionalmente
    if (val <= 12) {
      const base = Number(segmento.ajudaCusto) || 1619;
      return round2((val / 8) * base);
    }
    // Se informou o valor em R$ diretamente (ex: 809.50)
    return round2(val);
  }
  return Number(segmento.ajudaCusto) || 0;
}


export function bolsaEstagiaria(horasSemanais: number): number {
  return round2((1000 / 30) * horasSemanais);
}

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function gerarLancamento(
  professor: Professor,
  segmento: Segmento,
  competencia: string
): Omit<Lancamento, 'id'> {
  const isMon = isMonitora(segmento.nome);

  if (isMon) {
    const totalPagar = getMonitoraValor(professor, segmento);
    const rawVal = Number(professor.segmentoHoras?.[segmento.id]) || 0;
    const hsSemanais = rawVal > 0 && rawVal <= 12
      ? rawVal
      : (rawVal > 12 ? round1((totalPagar / (Number(segmento.ajudaCusto) || 1619)) * 8) : 0);
    const horasMensais = round4(calcularHorasMensais(hsSemanais));

    return {
      professorId: professor.id,
      segmentoId: segmento.id,
      competencia,
      horasMensais,
      repouso: 0,
      horasAtividade: 0,
      totalHoras: horasMensais,
      ajudaCusto: totalPagar,
      totalPagar,
      status: 'aberto',
    };
  }

  // Forçar Number() pois PostgreSQL NUMERIC retorna strings.
  // hasOwnProperty: 0 h EXPLÍCITO é 0, não "não informado" — o `||` antigo
  // tratava 0 como falsy e dava a carga padrão do segmento (item 20).
  const temHorasInformadas =
    professor.segmentoHoras != null &&
    Object.prototype.hasOwnProperty.call(professor.segmentoHoras, segmento.id);
  const horasBaseSemanais = temHorasInformadas
    ? Number(professor.segmentoHoras![segmento.id]) || 0
    : Number(professor.horasSemanais) || Number(segmento.horasSemanais) || 0;
  const horasMensais = round4(calcularHorasMensais(horasBaseSemanais));

  if (isEstagiaria(segmento.nome)) {
    const totalPagar = round2((1000 / 30) * horasBaseSemanais);
    return {
      professorId: professor.id,
      segmentoId: segmento.id,
      competencia,
      horasMensais,
      repouso: 0,
      horasAtividade: 0,
      totalHoras: horasMensais,
      ajudaCusto: 0,
      totalPagar,
      status: 'aberto',
    };
  }

  const percHA = calcularPercentualHA(segmento);
  const horasAtividade = round4(horasMensais * percHA);
  // Repouso = (Mensal + H.A.) / 6 (conforme solicitado: "dividido por 6")
  const repouso = round4((horasMensais + horasAtividade) / 6);
  const totalHoras = round4(calcularTotalHoras(horasMensais, repouso, horasAtividade));
  const valorHora = Number(segmento.valorHora) || 0;
  const ajudaCusto = Number(segmento.ajudaCusto) || 0;
  const totalPagar = round2(calcularTotalPagar(totalHoras, valorHora, ajudaCusto));

  return {
    professorId: professor.id,
    segmentoId: segmento.id,
    competencia,
    horasMensais,
    repouso,
    horasAtividade,
    totalHoras,
    ajudaCusto,
    totalPagar,
    status: 'aberto',
  };
}

// ─────────────────────────────────────────────────────────────
// Itens 5 e 20 — salário fixo, rateio por admissão/desligamento
// ─────────────────────────────────────────────────────────────

/** Fração do mês trabalhada na competência (0 a 1). Sem competência → 1. */
export function fracaoDiasCompetencia(professor: Professor, competencia: string): number {
  if (!competencia) return 1;
  const [y, m] = competencia.split('-').map(Number);
  if (!y || !m) return 1;
  const diasNoMes = new Date(y, m, 0).getDate();
  let inicio = 1;
  let fim = diasNoMes;

  if (professor.dataAdmissao) {
    const [ay, am, ad] = professor.dataAdmissao.split('-').map(Number);
    if (!ay || !am || !ad) return 1;
    // Admitido depois do mês da competência → 0 dias
    if (ay > y || (ay === y && am > m)) return 0;
    if (ay === y && am === m) inicio = Math.max(inicio, ad);
  }

  if (professor.dataDesligamento) {
    const [dy, dm, dd] = professor.dataDesligamento.split('-').map(Number);
    if (!dy || !dm || !dd) return 1;
    // Desligado antes do início do mês da competência → 0 dias
    if (dy < y || (dy === y && dm < m)) return 0;
    if (dy === y && dm === m) fim = Math.min(fim, dd);
  }

  const dias = fim - inicio + 1;
  if (dias <= 0) return 0;
  return dias / diasNoMes;
}

/**
 * O professor deve aparecer na competência? Inativo SEM data de desligamento
 * continua excluído (comportamento antigo preservado); com data, o vínculo é
 * decidido pelas datas de admissão/desligamento.
 */
export function professorVinculadoCompetencia(professor: Professor, competencia: string): boolean {
  if (!professor.ativo && !professor.dataDesligamento) return false;
  return fracaoDiasCompetencia(professor, competencia) > 0;
}

function aplicarFracao(l: Omit<Lancamento, 'id'>, fracao: number): Omit<Lancamento, 'id'> {
  if (fracao === 1) return l;
  return {
    ...l,
    horasMensais: round4(l.horasMensais * fracao),
    repouso: round4(l.repouso * fracao),
    horasAtividade: round4(l.horasAtividade * fracao),
    totalHoras: round4(l.totalHoras * fracao),
    ajudaCusto: round4(l.ajudaCusto * fracao),
    totalPagar: round2(l.totalPagar * fracao),
  };
}

/**
 * Gera TODOS os lançamentos do professor na competência (item 5):
 * - por turma (segmentos válidos), com rateio por admissão/desligamento;
 * - sem turma válida → salário fixo (coordenador sem turma deixava de gerar
 *   lançamento e a lista só mascarava o valor);
 * - professor com turma E salário fixo NÃO duplica (previne duplo pagamento).
 */
export function gerarLancamentosProfessor(
  professor: Professor,
  segmentos: Segmento[],
  competencia: string
): Omit<Lancamento, 'id'>[] {
  if (!professorVinculadoCompetencia(professor, competencia)) return [];

  const fracao = fracaoDiasCompetencia(professor, competencia);
  const vinculados = (professor.segmentoIds || [])
    .map((id) => segmentos.find((s) => s.id === id))
    .filter((s): s is Segmento => Boolean(s));

  if (vinculados.length > 0) {
    return vinculados.map((s) => aplicarFracao(gerarLancamento(professor, s, competencia), fracao));
  }

  const salario = Number(professor.salarioFixo) || 0;
  if (salario > 0) {
    return [
      {
        professorId: professor.id,
        segmentoId: '',
        competencia,
        horasMensais: 0,
        repouso: 0,
        horasAtividade: 0,
        totalHoras: 0,
        ajudaCusto: 0,
        totalPagar: round2(salario * fracao),
        status: 'aberto',
      },
    ];
  }

  return [];
}
