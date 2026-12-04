import { describe, expect, it } from 'vitest';
import {
  type Professor,
  type Segmento,
  fracaoDiasCompetencia,
  gerarLancamento,
  gerarLancamentosProfessor,
  professorVinculadoCompetencia,
} from './folhaTypes';

// ─────────────────────────────────────────────────────────────
// Fixtures
// ─────────────────────────────────────────────────────────────

const seg: Segmento = {
  id: 'seg-1',
  nome: 'Turma Inglês',
  horasSemanais: 8,
  percRepouso: 1 / 6,
  horasAtividade: 36, // 8h × 4.5 = 36h base → HA = 100% do base (36h)
  valorHora: 45,
  ajudaCusto: 0,
};

const segMonitora: Segmento = {
  id: 'seg-mon',
  nome: 'Monitora de Recepção',
  horasSemanais: 8,
  percRepouso: 1 / 6,
  horasAtividade: 36,
  valorHora: 0,
  ajudaCusto: 1619,
};

function prof(overrides: Partial<Professor> = {}): Professor {
  return {
    id: 'p1',
    nome: 'Professor Teste',
    cpf: '',
    dataAdmissao: '2026-01-01',
    segmentoIds: [],
    ativo: true,
    ...overrides,
  };
}

// ─────────────────────────────────────────────────────────────
// Item 5 (🔴) — salário fixo gera lançamento
// ─────────────────────────────────────────────────────────────

describe('item 5 — folha gera lançamento pelo salário fixo', () => {
  it('professor sem segmentos recebe lançamento pelo salário fixo', () => {
    const p = prof({ salarioFixo: 3500 });
    const lancs = gerarLancamentosProfessor(p, [seg], '2026-12');

    expect(lancs).toHaveLength(1);
    expect(lancs[0].professorId).toBe('p1');
    expect(lancs[0].segmentoId).toBe('');
    expect(lancs[0].totalPagar).toBe(3500);
    expect(lancs[0].competencia).toBe('2026-12');
    expect(lancs[0].status).toBe('aberto');
  });

  it('professor cuja turma não existe mais cai no salário fixo', () => {
    const p = prof({ salarioFixo: 3500, segmentoIds: ['sumiu'] });
    const lancs = gerarLancamentosProfessor(p, [seg], '2026-12');

    expect(lancs).toHaveLength(1);
    expect(lancs[0].segmentoId).toBe('');
    expect(lancs[0].totalPagar).toBe(3500);
  });

  it('professor com turma NÃO duplica com salário fixo (previne duplo pagamento)', () => {
    const p = prof({
      salarioFixo: 3500,
      segmentoIds: ['seg-1'],
      segmentoHoras: { 'seg-1': 8 },
    });
    const lancs = gerarLancamentosProfessor(p, [seg], '2026-12');

    expect(lancs).toHaveLength(1);
    expect(lancs[0].segmentoId).toBe('seg-1');
    // 8h/sem → 36h mensais + HA 36h + repouso (36+36)/6 = 12h → 84h × R$45 = R$3.780
    expect(lancs[0].totalPagar).toBe(3780);
  });

  it('sem segmentos e sem salário fixo não gera lançamento', () => {
    expect(gerarLancamentosProfessor(prof(), [seg], '2026-12')).toHaveLength(0);
  });
});

// ─────────────────────────────────────────────────────────────
// Item 20a (🟡) — 0 h explícito não vira carga padrão
// ─────────────────────────────────────────────────────────────

describe('item 20a — 0 horas é tratado como 0, não como "não informado"', () => {
  it('0 horas explícitas não herda a carga do segmento', () => {
    const p = prof({ segmentoIds: ['seg-1'], segmentoHoras: { 'seg-1': 0 } });
    const l = gerarLancamento(p, seg, '2026-12');

    expect(l.horasMensais).toBe(0);
    expect(l.totalHoras).toBe(0);
    expect(l.totalPagar).toBe(0);
  });

  it('monitora com 0h explícito não recebe a ajuda de custo padrão (R$ 1.619)', () => {
    const p = prof({ segmentoIds: ['seg-mon'], segmentoHoras: { 'seg-mon': 0 } });
    const l = gerarLancamento(p, segMonitora, '2026-12');

    expect(l.totalPagar).toBe(0);
  });

  it('regressão: sem horas informadas continua herdando a carga padrão do segmento', () => {
    const p = prof({ segmentoIds: ['seg-1'] });
    const l = gerarLancamento(p, seg, '2026-12');

    expect(l.totalPagar).toBe(3780);
  });
});

// ─────────────────────────────────────────────────────────────
// Item 20b (🟡) — admissão/desligamento respeitam a competência
// ─────────────────────────────────────────────────────────────

describe('item 20b — admissão/desligamento limitam e rateiam a competência', () => {
  it('quem entrou dia 20 recebe apenas a fração do mês (salário fixo)', () => {
    const p = prof({ salarioFixo: 3500, dataAdmissao: '2026-12-20' });
    const lancs = gerarLancamentosProfessor(p, [seg], '2026-12');

    expect(lancs).toHaveLength(1);
    // 20/12 a 31/12 = 12 dias de 31 → 3500 × 12/31 = 1354,838… → 1354,84
    expect(lancs[0].totalPagar).toBe(1354.84);
  });

  it('rateio também se aplica ao lançamento por turma', () => {
    const p = prof({
      segmentoIds: ['seg-1'],
      segmentoHoras: { 'seg-1': 8 },
      dataAdmissao: '2026-12-16',
    });
    const lancs = gerarLancamentosProfessor(p, [seg], '2026-12');

    expect(lancs).toHaveLength(1);
    // 16/12 a 31/12 = 16 dias de 31 → 3780 × 16/31 = 1950,967… → 1950,97
    expect(lancs[0].totalPagar).toBe(1950.97);
  });

  it('quem entrou DEPOIS do fim da competência não recebe nada', () => {
    const p = prof({ salarioFixo: 3500, dataAdmissao: '2026-07-05' });

    expect(gerarLancamentosProfessor(p, [seg], '2026-06')).toHaveLength(0);
    expect(professorVinculadoCompetencia(p, '2026-06')).toBe(false);
    expect(professorVinculadoCompetencia(p, '2026-07')).toBe(true);
  });

  it('desligado em julho continua no fechamento de junho, mês cheio', () => {
    const p = prof({ salarioFixo: 3500, ativo: false, dataDesligamento: '2026-07-31' });
    const lancs = gerarLancamentosProfessor(p, [seg], '2026-06');

    expect(lancs).toHaveLength(1);
    expect(lancs[0].totalPagar).toBe(3500);
  });

  it('desligado antes do início da competência não recebe nada', () => {
    const p = prof({ salarioFixo: 3500, ativo: false, dataDesligamento: '2026-05-31' });

    expect(gerarLancamentosProfessor(p, [seg], '2026-06')).toHaveLength(0);
    expect(professorVinculadoCompetencia(p, '2026-06')).toBe(false);
  });

  it('desligado no meio do mês é rateado pelos dias trabalhados', () => {
    const p = prof({ salarioFixo: 3500, ativo: false, dataDesligamento: '2026-06-10' });
    const lancs = gerarLancamentosProfessor(p, [seg], '2026-06');

    expect(lancs).toHaveLength(1);
    // 01/06 a 10/06 = 10 dias de 30 → 3500 × 10/30 = 1166,666… → 1166,67
    expect(lancs[0].totalPagar).toBe(1166.67);
  });

  it('professor inativo SEM data de desligamento continua excluído (comportamento antigo preservado)', () => {
    const p = prof({ salarioFixo: 3500, ativo: false });

    expect(gerarLancamentosProfessor(p, [seg], '2026-06')).toHaveLength(0);
  });

  it('sem competência válida (previews de cadastro) mantém valor cheio', () => {
    const p = prof({ salarioFixo: 3500, dataAdmissao: '2026-12-20' });
    const lancs = gerarLancamentosProfessor(p, [seg], '');

    expect(lancs).toHaveLength(1);
    expect(lancs[0].totalPagar).toBe(3500);
    expect(fracaoDiasCompetencia(p, '')).toBe(1);
  });

  it('fração de dias é calculada sobre o período da competência', () => {
    expect(fracaoDiasCompetencia(prof({ dataAdmissao: '2026-12-20' }), '2026-12')).toBeCloseTo(12 / 31, 5);
    expect(fracaoDiasCompetencia(prof({ dataDesligamento: '2026-06-10', ativo: false }), '2026-06')).toBeCloseTo(
      10 / 30,
      5
    );
    expect(fracaoDiasCompetencia(prof(), '2026-02')).toBe(1); // mês cheio sem datas limítrofes
  });
});
