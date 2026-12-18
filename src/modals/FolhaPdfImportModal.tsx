import React, { useMemo, useState } from 'react';
import { CheckCircle2, AlertTriangle, UserPlus, UserCheck, Users, Loader2, X, FileText } from 'lucide-react';
import type { Bank, CentroCusto, ContaContabil, Supplier, TransactionStatus } from '../types';
import { api, apiAuth } from '../api';
import { cn, formatBRL, todayInputDate, matchesAccountType } from '../lib/utils';
import {
  type FolhaPdfParsed,
  sugerirEmpresaFolha,
  sugerirContaContabilFolha,
  matchSupplierForEmployee,
} from '../lib/folhaPdfParser';
import { DialogA11y } from '../components/ui/DialogA11y';

interface FolhaPdfImportModalProps {
  fileName: string;
  parsed: FolhaPdfParsed;
  suppliers: Supplier[];
  banks: Bank[];
  contasContabeis: ContaContabil[];
  centrosCusto: CentroCusto[];
  companyOptions: string[];
  onClose: () => void;
  onSuccess: (summary: { createdSuppliers: number; createdTxs: number; blockedTxs: number }) => void;
}

interface EditableRow {
  key: string;
  codigo: string;
  nomeOriginal: string;
  fornecedorFinal: string;
  cpf?: string;
  obs?: string;
  vencimento?: string;
  matchedSupplier: Supplier | null;
  valor: number;
  selected: boolean;
}

export const FolhaPdfImportModal: React.FC<FolhaPdfImportModalProps> = ({
  fileName,
  parsed,
  suppliers,
  banks,
  contasContabeis,
  centrosCusto,
  companyOptions,
  onClose,
  onSuccess,
}) => {
  const defaultContaId = useMemo(
    () => sugerirContaContabilFolha(parsed.calculo, contasContabeis),
    [parsed.calculo, contasContabeis]
  );

  const [contaContabilId, setContaContabilId] = useState<string>(defaultContaId ? String(defaultContaId) : '');
  const [empresa, setEmpresa] = useState<string>(() => sugerirEmpresaFolha(parsed.empresaPdf, companyOptions));
  const [centroCustoId, setCentroCustoId] = useState<string>('');
  const [vencimento, setVencimento] = useState<string>(parsed.vencimentoSugerido || todayInputDate());
  const [status, setStatus] = useState<TransactionStatus>(parsed.statusSugerido || 'PENDENTE');
  const [banco, setBanco] = useState<string>(() => {
    if (!parsed.bancoSugerido) return '';
    const target = parsed.bancoSugerido.toUpperCase();
    const match = banks.find((b) => b.ativo && b.nome.toUpperCase() === target)
      || banks.find((b) => b.ativo && b.nome.toUpperCase().includes(target));
    return match ? match.nome : '';
  });
  const [pagamento, setPagamento] = useState<string>(parsed.vencimentoSugerido || todayInputDate());
  const [agruparNoExtrato, setAgruparNoExtrato] = useState<boolean>(true);
  const [descricaoBase, setDescricaoBase] = useState<string>(() => {
    const parts = [parsed.calculo || 'Folha de Pagamento', parsed.competencia ? `Comp. ${parsed.competencia}` : ''].filter(Boolean);
    return parts.join(' - ');
  });

  const [rows, setRows] = useState<EditableRow[]>(() =>
    parsed.itens.map((it, idx) => {
      const matched = matchSupplierForEmployee(it.nome, suppliers);
      return {
        key: `${it.codigo}-${idx}`,
        codigo: it.codigo,
        nomeOriginal: it.nome,
        fornecedorFinal: matched ? matched.nome : it.nome,
        cpf: it.cpf,
        obs: it.obs,
        vencimento: it.vencimento,
        matchedSupplier: matched,
        valor: it.valor,
        selected: true,
      };
    })
  );

  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const contasDespesa = useMemo(
    () => contasContabeis.filter((c) => c.ativo !== false && matchesAccountType(c, 'DESPESA')),
    [contasContabeis]
  );

  const selectedRows = useMemo(() => rows.filter((r) => r.selected), [rows]);
  const selectedTotal = useMemo(
    () => selectedRows.reduce((acc, r) => acc + Math.round(r.valor * 100), 0) / 100,
    [selectedRows]
  );

  // Conta quantos fornecedores únicos novos serão criados (preservando CPF se vier no arquivo)
  const newSuppliersToCreate = useMemo(() => {
    const unique = new Map<string, { nome: string; cnpj?: string }>();
    for (const r of selectedRows) {
      const liveMatch = matchSupplierForEmployee(r.fornecedorFinal, suppliers);
      if (!liveMatch) {
        const key = r.fornecedorFinal.trim().toUpperCase();
        if (key && !unique.has(key)) {
          unique.set(key, { nome: r.fornecedorFinal.trim(), cnpj: r.cpf });
        }
      }
    }
    return Array.from(unique.values());
  }, [selectedRows, suppliers]);

  const toggleAll = () => {
    const allSel = rows.every((r) => r.selected);
    setRows((prev) => prev.map((r) => ({ ...r, selected: !allSel })));
  };

  const handleConfirm = async () => {
    setErrorMsg('');
    if (!contaContabilId) {
      setErrorMsg('Selecione a Conta Contábil antes de lançar (ex.: 3.39 13º Salário, 3.40 Férias ou 3.1 Folha).');
      return;
    }
    if (!vencimento) {
      setErrorMsg('Informe a data de vencimento.');
      return;
    }
    if (status === 'PAGO' && !banco) {
      setErrorMsg('Selecione o Banco para lançamentos marcados como PAGO (assim eles aparecem no Extrato do Banco).');
      return;
    }
    if (status === 'PAGO' && !pagamento) {
      setErrorMsg('Informe a data de pagamento para lançamentos marcados como PAGO.');
      return;
    }
    if (selectedRows.length === 0) {
      setErrorMsg('Selecione pelo menos um funcionário para lançar.');
      return;
    }

    setIsSaving(true);
    try {
      const uid = apiAuth.getUid() || '';

      // 1. Cria automaticamente os fornecedores novos que ainda não existem no banco
      let createdSuppliers = 0;
      if (newSuppliersToCreate.length > 0) {
        await api.createSuppliersBatch(
          newSuppliersToCreate.map((s) => ({
            uid,
            nome: s.nome,
            ...(s.cnpj ? { cnpj: s.cnpj } : {}),
          }))
        );
        createdSuppliers = newSuppliersToCreate.length;
      }

      // Detecta nomes repetidos no mesmo PDF (ex: funcionário com 2 matrículas) para diferenciar a descrição
      const nameCount = new Map<string, number>();
      for (const r of selectedRows) {
        const k = r.fornecedorFinal.trim().toUpperCase();
        nameCount.set(k, (nameCount.get(k) || 0) + 1);
      }

      const lotePagamentoId =
        status === 'PAGO' && agruparNoExtrato && selectedRows.length > 1 && typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : null;
      const lotePagamentoDesc = lotePagamentoId
        ? `${descricaoBase.trim() || 'Folha de Pagamento'} - ${empresa || 'CN'}`
        : null;

      const txPayloads = selectedRows.map((r) => {
        const k = r.fornecedorFinal.trim().toUpperCase();
        const hasMultipleLinks = (nameCount.get(k) || 0) > 1;
        const descBase = descricaoBase.trim() || 'Folha de Pagamento';
        const descWithObs = r.obs ? `${descBase} (${r.obs})` : descBase;
        const descFinal = hasMultipleLinks
          ? `${descWithObs} (Cód. ${r.codigo})`
          : descWithObs;

        return {
          uid,
          fornecedor: r.fornecedorFinal.trim(),
          descricao: descFinal,
          empresa: empresa || 'CN',
          vencimento: r.vencimento || vencimento,
          pagamento: status === 'PAGO' ? pagamento : null,
          valor: Math.round(r.valor * 100) / 100,
          status,
          banco: status === 'PAGO' && banco ? banco : null,
          tipo: 'DESPESA' as const,
          conta_contabil_id: Number(contaContabilId),
          centro_custo_id: centroCustoId ? Number(centroCustoId) : null,
          lote_pagamento_id: lotePagamentoId,
          lote_pagamento_descricao: lotePagamentoDesc,
        };
      });

      // 2. Envia os lançamentos em lote (blocos de 100 para manter resposta rápida)
      let createdTxs = 0;
      let blockedTxs = 0;
      const CHUNK = 100;
      for (let i = 0; i < txPayloads.length; i += CHUNK) {
        const chunk = txPayloads.slice(i, i + CHUNK);
        const res = await api.createTransactionsBatch(chunk as any);
        createdTxs += Number(res?.count || 0);
        blockedTxs += Number(res?.blocked || 0);
      }

      onSuccess({ createdSuppliers, createdTxs, blockedTxs });
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao importar relatório da folha.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Importar Relatório PDF da Folha"
      className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-background/85 backdrop-blur-sm"
    >
      <DialogA11y onClose={onClose} />
      <div className="glass-card w-full max-w-5xl max-h-[92vh] flex flex-col border border-white/10 shadow-[0_0_60px_rgba(0,0,0,0.6)] overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between gap-4 bg-surface/90">
          <div className="min-w-0">
            <h3 className="text-lg font-black font-headline text-on-surface flex items-center gap-2">
              <FileText size={20} className="text-primary shrink-0" />
              Importar Folha de Pagamento (PDF / Planilha / Print)
            </h3>
            <p className="text-xs text-on-surface-variant truncate mt-0.5">
              {fileName} {parsed.empresaPdf ? `• ${parsed.empresaPdf}` : ''} {parsed.calculo ? `• ${parsed.calculo}` : ''} {parsed.competencia ? `(${parsed.competencia})` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-white/10 transition"
          >
            <X size={18} />
          </button>
        </div>

        {/* Configurações do Lançamento */}
        <div className="p-5 border-b border-white/10 bg-surface-variant/10 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-[10px] font-black uppercase text-primary mb-1">
                Conta Contábil * (para todos os lançamentos)
              </label>
              <select
                value={contaContabilId}
                onChange={(e) => setContaContabilId(e.target.value)}
                className="w-full bg-[#161b2a] border border-primary/40 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-primary"
              >
                <option value="">Selecione a conta contábil...</option>
                {contasDespesa.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.codigo} - {c.nome}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Empresa</label>
              <select
                value={empresa}
                onChange={(e) => setEmpresa(e.target.value)}
                className="w-full bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-primary"
              >
                {companyOptions.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Centro de Custo</label>
              <select
                value={centroCustoId}
                onChange={(e) => setCentroCustoId(e.target.value)}
                className="w-full bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-primary"
              >
                <option value="">Não informado</option>
                {centrosCusto.filter((c) => c.ativo !== false).map((cc) => (
                  <option key={cc.id} value={String(cc.id)}>{cc.codigo} - {cc.nome}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="lg:col-span-2">
              <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Descrição</label>
              <input
                type="text"
                value={descricaoBase}
                onChange={(e) => setDescricaoBase(e.target.value)}
                placeholder="Ex: 13º Integral - Comp. 12/2026"
                className="w-full bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-primary"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Vencimento *</label>
              <input
                type="date"
                value={vencimento}
                onChange={(e) => setVencimento(e.target.value)}
                className="w-full bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-primary"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as TransactionStatus)}
                className="w-full bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-primary"
              >
                <option value="PENDENTE">PENDENTE (A Pagar)</option>
                <option value="PAGO">PAGO (Já quitado)</option>
              </select>
            </div>

            {status === 'PAGO' && (
              <div>
                <label className="block text-[10px] font-black uppercase text-primary mb-1">Banco * (para o Extrato)</label>
                <select
                  value={banco}
                  onChange={(e) => setBanco(e.target.value)}
                  className="w-full bg-[#161b2a] border border-primary/40 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-primary"
                >
                  <option value="">Selecione o banco...</option>
                  {banks.filter((b) => b.ativo).map((b) => (
                    <option key={b.id} value={b.nome}>{b.nome}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {status === 'PAGO' && (
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-48">
                <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Data de Pagamento *</label>
                <input
                  type="date"
                  value={pagamento}
                  onChange={(e) => setPagamento(e.target.value)}
                  className="w-full bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-primary"
                />
              </div>
              <div className="flex-1 min-w-[260px] flex items-center gap-2.5 bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-3 py-2">
                <input
                  id="folha-agrupar-extrato"
                  type="checkbox"
                  checked={agruparNoExtrato}
                  onChange={(e) => setAgruparNoExtrato(e.target.checked)}
                  className="accent-emerald-500 w-4 h-4 shrink-0 cursor-pointer"
                />
                <label htmlFor="folha-agrupar-extrato" className="text-xs text-emerald-200 cursor-pointer">
                  <strong>Agrupar em 1 saída única no Extrato do Banco ({formatBRL(selectedTotal)})</strong> — mantém todos os {selectedRows.length} lançamentos individuais nos nomes dos funcionários.
                </label>
              </div>
            </div>
          )}

          {/* Barra de conferência */}
          <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
            <span className={cn(
              'inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-bold',
              parsed.confereTotal ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30' : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
            )}>
              {parsed.confereTotal ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
              {parsed.totalInformado !== null
                ? (parsed.confereTotal
                    ? `Total confere no centavo: ${formatBRL(parsed.somaItens)}`
                    : `Soma lida: ${formatBRL(parsed.somaItens)} | Total no PDF: ${formatBRL(parsed.totalInformado)}`)
                : `Total lido: ${formatBRL(parsed.somaItens)}`}
            </span>

            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/5 text-on-surface font-semibold">
              <Users size={13} className="text-primary" />
              {selectedRows.length} de {rows.length} selecionado(s) ({formatBRL(selectedTotal)})
            </span>

            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30 font-bold">
              <UserPlus size={13} />
              {newSuppliersToCreate.length} novo(s) fornecedor(es) serão criados
            </span>
          </div>
        </div>

        {/* Lista de Funcionários */}
        <div className="flex-1 overflow-y-auto">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 bg-surface z-10 border-b border-white/10">
              <tr className="text-[10px] font-black uppercase text-on-surface-variant">
                <th className="px-4 py-2.5 w-10">
                  <input
                    type="checkbox"
                    checked={rows.length > 0 && rows.every((r) => r.selected)}
                    onChange={toggleAll}
                    className="accent-primary"
                  />
                </th>
                <th className="px-3 py-2.5 w-16">Cód.</th>
                <th className="px-3 py-2.5">Funcionário / Fornecedor (editável)</th>
                <th className="px-3 py-2.5 w-44">Cadastro Fornecedor</th>
                {rows.some((r) => Boolean(r.vencimento)) && (
                  <th className="px-3 py-2.5 w-32">Vencimento</th>
                )}
                <th className="px-4 py-2.5 text-right w-36">Valor Líquido (editável)</th>
              </tr>
            </thead>
            <tbody className="text-xs divide-y divide-white/5">
              {rows.map((r, idx) => {
                const liveMatch = matchSupplierForEmployee(r.fornecedorFinal, suppliers);
                return (
                  <tr key={r.key} className={cn('hover:bg-white/5 transition', !r.selected && 'opacity-40')}>
                    <td className="px-4 py-2">
                      <input
                        type="checkbox"
                        checked={r.selected}
                        onChange={() =>
                          setRows((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, selected: !item.selected } : item))
                          )
                        }
                        className="accent-primary"
                      />
                    </td>
                    <td className="px-3 py-2 font-mono text-on-surface-variant">{r.codigo}</td>
                    <td className="px-3 py-2">
                      <input
                        type="text"
                        value={r.fornecedorFinal}
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, fornecedorFinal: e.target.value } : item))
                          )
                        }
                        className="w-full bg-transparent border border-transparent hover:border-white/10 focus:border-primary focus:bg-[#161b2a] rounded px-2 py-1 text-xs text-on-surface outline-none"
                      />
                      {r.obs && (
                        <div className="px-2 text-[10px] text-on-surface-variant/80 truncate">
                          {r.obs}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {liveMatch ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-400">
                          <UserCheck size={11} /> Já cadastrado
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/15 text-sky-300">
                          <UserPlus size={11} /> Criar em Fornecedores
                        </span>
                      )}
                    </td>
                    {rows.some((rowItem) => Boolean(rowItem.vencimento)) && (
                      <td className="px-3 py-2">
                        <input
                          type="date"
                          value={r.vencimento || vencimento}
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, vencimento: e.target.value } : item))
                            )
                          }
                          className="bg-[#161b2a] border border-white/10 rounded px-2 py-1 text-[11px] text-white outline-none focus:border-primary"
                        />
                      </td>
                    )}
                    <td className="px-4 py-2 text-right">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={r.valor}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value.replace(',', '.'));
                          setRows((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, valor: Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : 0 }
                                : item
                            )
                          );
                        }}
                        className="w-28 text-right font-mono font-bold bg-transparent border border-transparent hover:border-white/15 focus:border-primary focus:bg-[#161b2a] rounded px-2 py-1 text-xs text-on-surface outline-none"
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-white/10 bg-surface/90 space-y-2">
          {errorMsg && (
            <p className="text-xs font-bold text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
              {errorMsg}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-on-surface-variant">
              Ao confirmar, cada funcionário selecionado será lançado individualmente e os novos serão cadastrados em <strong>Fornecedores</strong>.
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={onClose}
                className="px-4 py-2.5 rounded-lg border border-white/10 text-xs font-bold text-on-surface-variant hover:bg-white/5 transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isSaving || selectedRows.length === 0}
                onClick={handleConfirm}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-background text-xs font-black uppercase tracking-wider hover:opacity-90 transition disabled:opacity-50"
              >
                {isSaving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                {isSaving
                  ? 'Importando Folha...'
                  : `Lançar ${selectedRows.length} Funcionário(s) (${formatBRL(selectedTotal)})`}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default FolhaPdfImportModal;
