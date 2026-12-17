import React, { useEffect, useState, useMemo } from 'react';
import { Repeat, Plus, Play, Pause, Trash2, Loader2, CalendarCheck2 } from 'lucide-react';
import type { Recorrencia, ContaContabil, CentroCusto, Bank } from '../types';
import { api, apiAuth } from '../api';
import { cn, formatBRL, parseMoneyToNumber, matchesAccountType } from '../lib/utils';

interface RecorrenciasPanelProps {
  contasContabeis: ContaContabil[];
  centrosCusto: CentroCusto[];
  companyOptions: string[];
  banks: Bank[];
  showNotification: (msg: string, type?: 'success' | 'error' | 'info') => void;
  onGenerated: () => void;
}

export const RecorrenciasPanel: React.FC<RecorrenciasPanelProps> = ({
  contasContabeis,
  centrosCusto,
  companyOptions,
  banks,
  showNotification,
  onGenerated,
}) => {
  const now = new Date();
  const defaultCompetencia = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  const [items, setItems] = useState<Recorrencia[]>([]);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [competencia, setCompetencia] = useState(defaultCompetencia);

  const [form, setForm] = useState({
    fornecedor: '',
    descricao: '',
    empresa: companyOptions[0] || 'CN',
    tipo: 'DESPESA' as 'DESPESA' | 'RECEITA',
    valor: '',
    dia_vencimento: '10',
    frequencia: 'MENSAL' as 'MENSAL' | 'QUINZENAL' | 'ANUAL',
    conta_contabil_id: '',
    centro_custo_id: '',
    banco: '',
  });
  const [submitting, setSubmitting] = useState(false);

  const canWrite = apiAuth.canWrite();

  const loadItems = async () => {
    setLoading(true);
    try {
      const data = await api.getRecorrencias();
      setItems(Array.isArray(data) ? data : []);
    } catch (err: any) {
      showNotification(err?.message || 'Erro ao carregar recorrências.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadItems();
  }, []);

  const filteredContas = useMemo(
    () => contasContabeis.filter((c) => c.ativo !== false && matchesAccountType(c, form.tipo)),
    [contasContabeis, form.tipo]
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite) {
      showNotification('Perfil Consulta não pode criar recorrências.', 'error');
      return;
    }
    const valorNum = parseMoneyToNumber(form.valor);
    if (!form.fornecedor.trim() || !form.descricao.trim() || !Number.isFinite(valorNum) || valorNum <= 0) {
      showNotification('Preencha fornecedor, descrição e valor maior que zero.', 'error');
      return;
    }

    setSubmitting(true);
    try {
      await api.createRecorrencia({
        fornecedor: form.fornecedor.trim(),
        descricao: form.descricao.trim(),
        empresa: form.empresa || 'CN',
        tipo: form.tipo,
        valor: valorNum,
        dia_vencimento: Math.min(31, Math.max(1, Number(form.dia_vencimento) || 10)),
        frequencia: form.frequencia,
        conta_contabil_id: form.conta_contabil_id ? Number(form.conta_contabil_id) : null,
        centro_custo_id: form.centro_custo_id ? Number(form.centro_custo_id) : null,
        banco: form.banco || null,
        ativo: true,
      });
      setForm((prev) => ({
        ...prev,
        fornecedor: '',
        descricao: '',
        valor: '',
      }));
      showNotification('Lançamento recorrente cadastrado!', 'success');
      await loadItems();
    } catch (err: any) {
      showNotification(err?.message || 'Erro ao cadastrar recorrência.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleGenerateMonth = async (recorrenciaId?: string) => {
    if (!canWrite) {
      showNotification('Perfil Consulta não pode gerar lançamentos.', 'error');
      return;
    }
    setGenerating(true);
    try {
      const res = await api.gerarRecorrencias(competencia, recorrenciaId);
      if (res.created > 0) {
        showNotification(
          `${res.created} lançamento(s) gerado(s) para ${res.competencia}${res.skipped > 0 ? ` (${res.skipped} já existiam)` : ''}.`,
          'success'
        );
        onGenerated();
      } else {
        showNotification(`Nenhum lançamento novo para gerar em ${res.competencia} (${res.skipped} já gerados).`, 'info');
      }
      await loadItems();
    } catch (err: any) {
      showNotification(err?.message || 'Erro ao gerar recorrências.', 'error');
    } finally {
      setGenerating(false);
    }
  };

  const handleToggleActive = async (rec: Recorrencia) => {
    try {
      await api.updateRecorrencia(rec.id, { ativo: !rec.ativo });
      showNotification(rec.ativo ? 'Recorrência pausada.' : 'Recorrência reativada.', 'success');
      await loadItems();
    } catch (err: any) {
      showNotification(err?.message || 'Erro ao atualizar recorrência.', 'error');
    }
  };

  const handleDelete = async (rec: Recorrencia) => {
    if (!window.confirm(`Excluir o modelo recorrente "${rec.fornecedor} - ${rec.descricao}"?`)) return;
    try {
      await api.deleteRecorrencia(rec.id);
      showNotification('Recorrência excluída.', 'success');
      await loadItems();
    } catch (err: any) {
      showNotification(err?.message || 'Erro ao excluir recorrência.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Gerador do Mês */}
      <div className="glass-card p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-black font-headline text-on-surface flex items-center gap-2">
            <Repeat size={20} className="text-primary" />
            Lançamentos Recorrentes
          </h2>
          <p className="text-xs text-on-surface-variant mt-1">
            Cadastre despesas e receitas fixas (aluguel, internet, energia, mensalidades) e gere os lançamentos do mês com 1 clique.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div>
            <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Competência</label>
            <input
              type="month"
              value={competencia}
              onChange={(e) => setCompetencia(e.target.value)}
              className="bg-surface-variant/30 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
            />
          </div>
          <button
            type="button"
            disabled={generating || !canWrite || items.filter((i) => i.ativo).length === 0}
            onClick={() => handleGenerateMonth()}
            className="mt-4 inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-primary text-background text-xs font-black uppercase tracking-wider hover:opacity-90 transition disabled:opacity-50"
          >
            {generating ? <Loader2 size={14} className="animate-spin" /> : <CalendarCheck2 size={14} />}
            Gerar Mês ({competencia})
          </button>
        </div>
      </div>

      {/* Formulário de Novo Modelo Recorrente */}
      {canWrite && (
        <form onSubmit={handleCreate} className="glass-card p-5 space-y-4">
          <h3 className="text-xs font-black uppercase tracking-wider text-primary flex items-center gap-1.5">
            <Plus size={14} /> Novo Modelo Recorrente
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Fornecedor / Origem *</label>
              <input
                type="text"
                required
                placeholder="Ex: Energisa / Imobiliária"
                value={form.fornecedor}
                onChange={(e) => setForm({ ...form, fornecedor: e.target.value })}
                className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Descrição *</label>
              <input
                type="text"
                required
                placeholder="Ex: Aluguel Sede"
                value={form.descricao}
                onChange={(e) => setForm({ ...form, descricao: e.target.value })}
                className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Valor (R$) *</label>
              <input
                type="text"
                inputMode="decimal"
                required
                placeholder="0,00"
                value={form.valor}
                onChange={(e) => setForm({ ...form, valor: e.target.value.replace(/[^0-9.,]/g, '') })}
                className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Dia Venc.</label>
                <input
                  type="number"
                  min={1}
                  max={31}
                  required
                  value={form.dia_vencimento}
                  onChange={(e) => setForm({ ...form, dia_vencimento: e.target.value })}
                  className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Tipo</label>
                <select
                  value={form.tipo}
                  onChange={(e) => setForm({ ...form, tipo: e.target.value as any, conta_contabil_id: '' })}
                  className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-2 py-2 text-xs text-on-surface outline-none focus:border-primary"
                >
                  <option value="DESPESA">Despesa</option>
                  <option value="RECEITA">Receita</option>
                </select>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Empresa</label>
              <select
                value={form.empresa}
                onChange={(e) => setForm({ ...form, empresa: e.target.value })}
                className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
              >
                {companyOptions.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Conta Contábil</label>
              <select
                value={form.conta_contabil_id}
                onChange={(e) => setForm({ ...form, conta_contabil_id: e.target.value })}
                className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
              >
                <option value="">Automática</option>
                {filteredContas.map((c) => (
                  <option key={c.id} value={String(c.id)}>{c.codigo} - {c.nome}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Centro de Custo</label>
              <select
                value={form.centro_custo_id}
                onChange={(e) => setForm({ ...form, centro_custo_id: e.target.value })}
                className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
              >
                <option value="">Não informado</option>
                {centrosCusto.filter((c) => c.ativo !== false).map((cc) => (
                  <option key={cc.id} value={String(cc.id)}>{cc.codigo} - {cc.nome}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Banco Padrão</label>
              <select
                value={form.banco}
                onChange={(e) => setForm({ ...form, banco: e.target.value })}
                className="w-full bg-surface-variant/20 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
              >
                <option value="">Não informado</option>
                {banks.filter((b) => b.ativo).map((b) => (
                  <option key={b.id} value={b.nome}>{b.nome}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 rounded-lg bg-secondary/15 text-secondary border border-secondary/30 text-xs font-bold hover:bg-secondary/25 transition disabled:opacity-50"
            >
              {submitting ? 'Salvando...' : 'Salvar Recorrência'}
            </button>
          </div>
        </form>
      )}

      {/* Lista de Recorrências */}
      <div className="glass-card overflow-hidden">
        <div className="px-5 py-3.5 border-b border-surface-variant flex items-center justify-between">
          <h4 className="text-xs font-black uppercase tracking-wider text-on-surface">
            Modelos Cadastrados ({items.length})
          </h4>
        </div>

        {loading ? (
          <div className="p-10 flex items-center justify-center gap-2 text-on-surface-variant text-xs">
            <Loader2 size={18} className="animate-spin text-primary" /> Carregando recorrências...
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-surface-variant text-[10px] font-black uppercase text-on-surface-variant bg-surface-variant/20">
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Dia</th>
                  <th className="px-4 py-3">Fornecedor</th>
                  <th className="px-4 py-3">Descrição</th>
                  <th className="px-4 py-3">Empresa</th>
                  <th className="px-4 py-3 text-right">Valor</th>
                  <th className="px-4 py-3 text-center">Última Geração</th>
                  {canWrite && <th className="px-4 py-3 text-right">Ações</th>}
                </tr>
              </thead>
              <tbody className="text-xs divide-y divide-surface-variant/40">
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={canWrite ? 8 : 7} className="px-4 py-8 text-center text-on-surface-variant">
                      Nenhum lançamento recorrente cadastrado ainda.
                    </td>
                  </tr>
                ) : (
                  items.map((rec) => (
                    <tr key={rec.id} className={cn('hover:bg-white/5 transition', !rec.ativo && 'opacity-50')}>
                      <td className="px-4 py-2.5">
                        <span className={cn(
                          'inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold',
                          rec.ativo ? 'bg-emerald-500/15 text-emerald-400' : 'bg-white/10 text-on-surface-variant'
                        )}>
                          {rec.ativo ? 'Ativo' : 'Pausado'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono font-bold text-primary">Dia {String(rec.dia_vencimento).padStart(2, '0')}</td>
                      <td className="px-4 py-2.5 font-semibold text-on-surface">{rec.fornecedor}</td>
                      <td className="px-4 py-2.5 text-on-surface-variant">{rec.descricao}</td>
                      <td className="px-4 py-2.5 text-on-surface-variant">{rec.empresa}</td>
                      <td className={cn('px-4 py-2.5 text-right font-bold', rec.tipo === 'RECEITA' ? 'text-emerald-400' : 'text-rose-400')}>
                        {rec.tipo === 'RECEITA' ? '+' : '-'}{formatBRL(rec.valor)}
                      </td>
                      <td className="px-4 py-2.5 text-center font-mono text-on-surface-variant">
                        {rec.ultima_geracao || 'Nunca'}
                      </td>
                      {canWrite && (
                        <td className="px-4 py-2.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              title={`Gerar para ${competencia}`}
                              disabled={!rec.ativo || generating}
                              onClick={() => handleGenerateMonth(rec.id)}
                              className="p-1.5 rounded hover:bg-primary/15 text-primary disabled:opacity-30"
                            >
                              <CalendarCheck2 size={14} />
                            </button>
                            <button
                              type="button"
                              title={rec.ativo ? 'Pausar' : 'Reativar'}
                              onClick={() => handleToggleActive(rec)}
                              className="p-1.5 rounded hover:bg-white/10 text-on-surface-variant"
                            >
                              {rec.ativo ? <Pause size={14} /> : <Play size={14} />}
                            </button>
                            <button
                              type="button"
                              title="Excluir"
                              onClick={() => handleDelete(rec)}
                              className="p-1.5 rounded hover:bg-rose-500/15 text-rose-400"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
