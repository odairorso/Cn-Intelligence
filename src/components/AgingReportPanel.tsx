import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarClock, Clock, Printer, Loader2 } from 'lucide-react';
import type { Transaction, CentroCusto } from '../types';
import { api } from '../api';
import { cn, formatBRL, escapeHtml, toDisplayDate } from '../lib/utils';
import { calcularAgingVencimentos, type AgingBucketId } from '../lib/relatoriosGerenciais';

interface AgingReportPanelProps {
  centrosCusto: CentroCusto[];
  companyOptions: string[];
}

export const AgingReportPanel: React.FC<AgingReportPanelProps> = ({
  centrosCusto,
  companyOptions,
}) => {
  const [tipo, setTipo] = useState<'DESPESA' | 'RECEITA' | 'TODOS'>('DESPESA');
  const [empresa, setEmpresa] = useState<string>('TODOS');
  const [centroCustoId, setCentroCustoId] = useState<string>('TODOS');
  const [selectedBucket, setSelectedBucket] = useState<AgingBucketId | 'TODOS'>('TODOS');
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState<boolean>(false);

  const centroById = useMemo(() => {
    const map = new Map<number, CentroCusto>();
    for (const c of centrosCusto) map.set(c.id, c);
    return map;
  }, [centrosCusto]);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      try {
        const data = await api.getTransactions(
          5000,
          0,
          undefined,
          undefined,
          undefined,
          tipo === 'TODOS' ? undefined : tipo,
          empresa === 'TODOS' ? undefined : empresa,
          'NAO_PAGO',
          undefined,
          undefined,
          undefined,
          'vencimento',
          controller.signal,
          centroCustoId === 'TODOS' ? undefined : Number(centroCustoId)
        );
        if (!cancelled) setTransactions(Array.isArray(data) ? data : []);
      } catch (err: any) {
        if (err?.name !== 'AbortError') console.error('[Aging] Erro ao carregar:', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    const t = setTimeout(load, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
      controller.abort();
    };
  }, [tipo, empresa, centroCustoId]);

  const aging = useMemo(() => calcularAgingVencimentos(transactions), [transactions]);

  const displayedItems = useMemo(() => {
    if (selectedBucket === 'TODOS') {
      return aging.buckets.flatMap((b) => b.items);
    }
    return aging.buckets.find((b) => b.id === selectedBucket)?.items || [];
  }, [aging, selectedBucket]);

  const handlePrint = () => {
    const w = window.open('', '_blank', 'width=960,height=720');
    if (!w) return;
    const tipoLabel = tipo === 'DESPESA' ? 'Contas a Pagar' : tipo === 'RECEITA' ? 'Contas a Receber' : 'Todos em Aberto';

    const bucketRows = aging.buckets
      .map(
        (b) => `
        <tr>
          <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-weight:600;color:${b.isOverdue ? '#dc2626' : '#0f172a'};">${escapeHtml(b.label)}</td>
          <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:center;">${b.quantidade}</td>
          <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;">${escapeHtml(formatBRL(b.total))}</td>
          <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:right;">${b.percentual.toFixed(1)}%</td>
        </tr>`
      )
      .join('');

    w.document.write(`<!DOCTYPE html>
      <html lang="pt-BR">
      <head>
        <meta charset="utf-8" />
        <title>Relatório de Vencimentos (Aging) - CN Financeiro</title>
        <style>
          body { font-family: Arial, sans-serif; color: #0f172a; padding: 24px; font-size: 12px; }
          h1 { margin: 0 0 4px; font-size: 18px; }
          .meta { color: #475569; margin-bottom: 16px; }
          table { width: 100%; border-collapse: collapse; margin-bottom: 18px; }
          th { background: #f1f5f9; text-align: left; padding: 8px; border-bottom: 2px solid #cbd5e1; font-size: 11px; text-transform: uppercase; }
        </style>
      </head>
      <body>
        <h1>Relatório de Vencimentos (Aging) — Grupo CN</h1>
        <div class="meta">
          Visão: <strong>${escapeHtml(tipoLabel)}</strong> |
          Empresa: <strong>${escapeHtml(empresa)}</strong> |
          Total em Aberto: <strong>${escapeHtml(formatBRL(aging.totalAberto))}</strong> |
          Vencido: <strong style="color:#dc2626;">${escapeHtml(formatBRL(aging.totalVencido))} (${aging.percentualVencido.toFixed(1)}%)</strong>
        </div>
        <table>
          <thead>
            <tr><th>Faixa de Vencimento</th><th style="text-align:center;">Títulos</th><th style="text-align:right;">Valor Total</th><th style="text-align:right;">% do Aberto</th></tr>
          </thead>
          <tbody>${bucketRows}</tbody>
        </table>
      </body>
      </html>`);
    w.document.close();
    w.focus();
    setTimeout(() => {
      w.print();
    }, 250);
  };

  return (
    <div className="space-y-6">
      {/* Filtros */}
      <div className="glass-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-on-surface flex items-center gap-2">
              <CalendarClock size={18} className="text-primary" />
              Relatório de Vencimentos (Aging)
            </h3>
            <p className="text-xs text-on-surface-variant">
              Distribuição dos títulos em aberto por faixas de atraso e próximos vencimentos.
            </p>
          </div>
          <button
            type="button"
            onClick={handlePrint}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-primary/10 text-primary border border-primary/20 text-xs font-bold hover:bg-primary/20 transition"
          >
            <Printer size={14} /> Imprimir / PDF
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Carteira</label>
            <select
              value={tipo}
              onChange={(e) => setTipo(e.target.value as any)}
              className="w-full bg-surface-variant/30 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
            >
              <option value="DESPESA">Contas a Pagar (Despesas)</option>
              <option value="RECEITA">Contas a Receber (Receitas)</option>
              <option value="TODOS">Ambas (Pagar + Receber)</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Empresa</label>
            <select
              value={empresa}
              onChange={(e) => setEmpresa(e.target.value)}
              className="w-full bg-surface-variant/30 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
            >
              <option value="TODOS">Todas as Empresas</option>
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
              className="w-full bg-surface-variant/30 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
            >
              <option value="TODOS">Todos os Centros de Custo</option>
              {centrosCusto.filter((c) => c.ativo !== false).map((cc) => (
                <option key={cc.id} value={String(cc.id)}>{cc.codigo} - {cc.nome}</option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* KPIs de Aging */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="glass-card p-5 border-l-4 border-rose-500">
          <div className="flex items-center justify-between text-xs text-on-surface-variant uppercase font-bold">
            <span>Total Vencido</span>
            <AlertTriangle size={16} className="text-rose-400" />
          </div>
          <p className="text-2xl font-black text-rose-400 mt-2">{formatBRL(aging.totalVencido)}</p>
          <p className="text-[11px] text-on-surface-variant mt-1">
            {aging.percentualVencido.toFixed(1)}% do total em aberto
          </p>
        </div>

        <div className="glass-card p-5 border-l-4 border-amber-500">
          <div className="flex items-center justify-between text-xs text-on-surface-variant uppercase font-bold">
            <span>Total a Vencer</span>
            <Clock size={16} className="text-amber-400" />
          </div>
          <p className="text-2xl font-black text-amber-400 mt-2">{formatBRL(aging.totalAVencer)}</p>
          <p className="text-[11px] text-on-surface-variant mt-1">
            {(100 - aging.percentualVencido).toFixed(1)}% do total em aberto
          </p>
        </div>

        <div className="glass-card p-5 border-l-4 border-primary">
          <div className="flex items-center justify-between text-xs text-on-surface-variant uppercase font-bold">
            <span>Total Geral em Aberto</span>
            <CalendarClock size={16} className="text-primary" />
          </div>
          <p className="text-2xl font-black text-on-surface mt-2">{formatBRL(aging.totalAberto)}</p>
          <p className="text-[11px] text-on-surface-variant mt-1">
            {aging.quantidadeTotal} título(s) pendente(s)
          </p>
        </div>
      </div>

      {loading ? (
        <div className="glass-card p-12 flex items-center justify-center gap-3 text-on-surface-variant">
          <Loader2 size={22} className="animate-spin text-primary" />
          <span className="text-sm font-medium">Analisando faixas de vencimento...</span>
        </div>
      ) : (
        <>
          {/* Cards clicáveis por Faixa */}
          <div className="glass-card p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-black uppercase tracking-wider text-on-surface">
                Faixas de Vencimento (clique para filtrar os títulos abaixo)
              </h4>
              {selectedBucket !== 'TODOS' && (
                <button
                  type="button"
                  onClick={() => setSelectedBucket('TODOS')}
                  className="text-xs font-bold text-primary hover:underline"
                >
                  Mostrar todas as faixas
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {aging.buckets.map((bucket) => {
                const isSelected = selectedBucket === bucket.id;
                return (
                  <button
                    key={bucket.id}
                    type="button"
                    onClick={() => setSelectedBucket(isSelected ? 'TODOS' : bucket.id)}
                    className={cn(
                      'text-left p-3.5 rounded-xl border transition',
                      isSelected
                        ? 'border-primary bg-primary/15 ring-1 ring-primary'
                        : 'border-surface-variant bg-surface-variant/10 hover:bg-surface-variant/25'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={cn('text-[11px] font-bold uppercase', bucket.isOverdue ? 'text-rose-400' : 'text-sky-400')}>
                        {bucket.label}
                      </span>
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white/5 text-on-surface-variant">
                        {bucket.quantidade}
                      </span>
                    </div>
                    <p className="text-base font-black text-on-surface mt-1.5">{formatBRL(bucket.total)}</p>
                    <div className="mt-2 h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                      <div
                        className={cn('h-full rounded-full', bucket.isOverdue ? 'bg-rose-500' : 'bg-sky-500')}
                        style={{ width: `${Math.min(100, bucket.percentual)}%` }}
                      />
                    </div>
                    <p className="text-[10px] text-on-surface-variant mt-1">{bucket.percentual.toFixed(1)}% do aberto</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Lista detalhada dos títulos */}
          <div className="glass-card overflow-hidden">
            <div className="px-5 py-3.5 border-b border-surface-variant flex items-center justify-between">
              <h4 className="text-xs font-black uppercase tracking-wider text-on-surface">
                Títulos Detalhados ({displayedItems.length})
              </h4>
            </div>
            <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-surface z-10">
                  <tr className="border-b border-surface-variant text-[10px] font-black uppercase text-on-surface-variant">
                    <th className="px-4 py-3">Vencimento</th>
                    <th className="px-4 py-3">Situação</th>
                    <th className="px-4 py-3">Fornecedor</th>
                    <th className="px-4 py-3">Descrição</th>
                    <th className="px-4 py-3">Empresa</th>
                    <th className="px-4 py-3">Centro de Custo</th>
                    <th className="px-4 py-3 text-right">Valor</th>
                  </tr>
                </thead>
                <tbody className="text-xs divide-y divide-surface-variant/40">
                  {displayedItems.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-on-surface-variant">
                        Nenhum título em aberto nesta faixa.
                      </td>
                    </tr>
                  ) : (
                    displayedItems.slice(0, 200).map(({ transaction: tx, diasDelta, valor }) => {
                      const cc = typeof tx.centro_custo_id === 'number' ? centroById.get(tx.centro_custo_id) : undefined;
                      return (
                        <tr key={tx.id} className="hover:bg-white/5 transition">
                          <td className="px-4 py-2.5 font-mono text-on-surface">{toDisplayDate(tx.vencimento)}</td>
                          <td className="px-4 py-2.5">
                            {diasDelta < 0 ? (
                              <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-400">
                                {Math.abs(diasDelta)}d atraso
                              </span>
                            ) : diasDelta === 0 ? (
                              <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-400">
                                Vence hoje
                              </span>
                            ) : (
                              <span className="inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/15 text-sky-400">
                                Em {diasDelta}d
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 font-semibold text-on-surface">{tx.fornecedor}</td>
                          <td className="px-4 py-2.5 text-on-surface-variant max-w-xs truncate">{tx.descricao}</td>
                          <td className="px-4 py-2.5 text-on-surface-variant">{tx.empresa}</td>
                          <td className="px-4 py-2.5 text-on-surface-variant">
                            {cc ? `${cc.codigo} - ${cc.nome}` : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-bold text-on-surface">{formatBRL(valor)}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
