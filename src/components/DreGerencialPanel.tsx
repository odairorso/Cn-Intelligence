import React, { useEffect, useMemo, useState } from 'react';
import { Printer, TrendingUp, TrendingDown, Calculator, Layers, Loader2 } from 'lucide-react';
import type { Transaction, ContaContabil, CentroCusto } from '../types';
import { api } from '../api';
import { cn, formatBRL, escapeHtml } from '../lib/utils';
import { calcularDreGerencial, type DreRegime } from '../lib/relatoriosGerenciais';

interface DreGerencialPanelProps {
  contasContabeis: ContaContabil[];
  centrosCusto: CentroCusto[];
  companyOptions: string[];
}

const MONTHS = [
  { value: 'TODOS', label: 'Ano Inteiro' },
  { value: '01', label: 'Janeiro' },
  { value: '02', label: 'Fevereiro' },
  { value: '03', label: 'Março' },
  { value: '04', label: 'Abril' },
  { value: '05', label: 'Maio' },
  { value: '06', label: 'Junho' },
  { value: '07', label: 'Julho' },
  { value: '08', label: 'Agosto' },
  { value: '09', label: 'Setembro' },
  { value: '10', label: 'Outubro' },
  { value: '11', label: 'Novembro' },
  { value: '12', label: 'Dezembro' },
];

export const DreGerencialPanel: React.FC<DreGerencialPanelProps> = ({
  contasContabeis,
  centrosCusto,
  companyOptions,
}) => {
  const currentYear = new Date().getFullYear();
  const [regime, setRegime] = useState<DreRegime>('caixa');
  const [year, setYear] = useState<string>(String(currentYear));
  const [month, setMonth] = useState<string>('TODOS');
  const [empresa, setEmpresa] = useState<string>('TODOS');
  const [centroCustoId, setCentroCustoId] = useState<string>('TODOS');
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState<boolean>(false);

  const years = useMemo(() => {
    const arr: string[] = [];
    for (let y = currentYear + 1; y >= 2020; y -= 1) arr.push(String(y));
    return arr;
  }, [currentYear]);

  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      try {
        const data = await api.getTransactions(
          5000,
          0,
          year === 'TODOS' ? undefined : year,
          month === 'TODOS' ? undefined : month,
          undefined,
          undefined,
          empresa === 'TODOS' ? undefined : empresa,
          regime === 'caixa' ? 'PAGO' : undefined,
          undefined,
          undefined,
          undefined,
          regime === 'caixa' ? 'pagamento' : 'vencimento',
          controller.signal,
          centroCustoId === 'TODOS' ? undefined : Number(centroCustoId)
        );
        if (!cancelled) setTransactions(Array.isArray(data) ? data : []);
      } catch (err: any) {
        if (err?.name !== 'AbortError') console.error('[DRE] Erro ao carregar:', err);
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
  }, [regime, year, month, empresa, centroCustoId]);

  const dre = useMemo(
    () => calcularDreGerencial(transactions, contasContabeis, centrosCusto, regime),
    [transactions, contasContabeis, centrosCusto, regime]
  );

  const handlePrint = () => {
    const w = window.open('', '_blank', 'width=960,height=720');
    if (!w) return;
    const monthLabel = MONTHS.find((m) => m.value === month)?.label || month;
    const ccLabel = centroCustoId === 'TODOS'
      ? 'Todos'
      : (() => {
          const found = centrosCusto.find((c) => String(c.id) === centroCustoId);
          return found ? `${found.codigo} - ${found.nome}` : centroCustoId;
        })();

    const rowsHtml = (items: typeof dre.receitasPorConta) =>
      items
        .map(
          (item) => `
          <tr>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;font-family:monospace;">${escapeHtml(item.codigo)}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(item.nome)}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:center;">${item.quantidade}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:600;">${escapeHtml(formatBRL(item.total))}</td>
            <td style="padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:right;">${item.percentualReceita.toFixed(1)}%</td>
          </tr>`
        )
        .join('');

    w.document.write(`<!DOCTYPE html>
      <html lang="pt-BR">
      <head>
        <meta charset="utf-8" />
        <title>DRE Gerencial - CN Financeiro</title>
        <style>
          body { font-family: Arial, sans-serif; color: #0f172a; padding: 24px; font-size: 12px; }
          h1 { margin: 0 0 4px; font-size: 18px; }
          .meta { color: #475569; margin-bottom: 16px; }
          table { width: 100%; border-collapse: collapse; margin-bottom: 18px; }
          th { background: #f1f5f9; text-align: left; padding: 8px; border-bottom: 2px solid #cbd5e1; font-size: 11px; text-transform: uppercase; }
          .section-row td { background: #e2e8f0; font-weight: 700; padding: 8px; }
          .total-box { display: flex; gap: 16px; margin-bottom: 18px; }
          .card { flex: 1; border: 1px solid #cbd5e1; border-radius: 6px; padding: 10px 12px; }
          .card .lbl { font-size: 10px; text-transform: uppercase; color: #64748b; }
          .card .val { font-size: 16px; font-weight: 700; margin-top: 4px; }
        </style>
      </head>
      <body>
        <h1>DRE Gerencial — Grupo CN</h1>
        <div class="meta">
          Regime: <strong>${regime === 'caixa' ? 'Caixa (Pagos/Recebidos)' : 'Competência (Vencimento)'}</strong> |
          Período: <strong>${escapeHtml(monthLabel)} / ${escapeHtml(year)}</strong> |
          Empresa: <strong>${escapeHtml(empresa)}</strong> |
          Centro de Custo: <strong>${escapeHtml(ccLabel)}</strong>
        </div>
        <div class="total-box">
          <div class="card"><div class="lbl">(+) Receitas</div><div class="val" style="color:#059669;">${escapeHtml(formatBRL(dre.totalReceitas))}</div></div>
          <div class="card"><div class="lbl">(-) Despesas</div><div class="val" style="color:#dc2626;">${escapeHtml(formatBRL(dre.totalDespesas))}</div></div>
          <div class="card"><div class="lbl">(=) Resultado Líquido</div><div class="val" style="color:${dre.resultadoLiquido >= 0 ? '#059669' : '#dc2626'};">${escapeHtml(formatBRL(dre.resultadoLiquido))}</div></div>
          <div class="card"><div class="lbl">Margem Líquida</div><div class="val">${dre.margemLiquidaPct.toFixed(1)}%</div></div>
        </div>
        <table>
          <thead>
            <tr><th>Código</th><th>Conta Contábil</th><th style="text-align:center;">Qtd</th><th style="text-align:right;">Valor</th><th style="text-align:right;">% AV</th></tr>
          </thead>
          <tbody>
            <tr class="section-row"><td colspan="3">(+) RECEITAS OPERACIONAIS</td><td style="text-align:right;">${escapeHtml(formatBRL(dre.totalReceitas))}</td><td style="text-align:right;">100.0%</td></tr>
            ${rowsHtml(dre.receitasPorConta) || '<tr><td colspan="5" style="padding:8px;text-align:center;color:#64748b;">Nenhuma receita no período</td></tr>'}
            <tr class="section-row"><td colspan="3">(-) DESPESAS OPERACIONAIS</td><td style="text-align:right;">${escapeHtml(formatBRL(dre.totalDespesas))}</td><td style="text-align:right;">${dre.totalReceitas > 0 ? ((dre.totalDespesas / dre.totalReceitas) * 100).toFixed(1) : '0.0'}%</td></tr>
            ${rowsHtml(dre.despesasPorConta) || '<tr><td colspan="5" style="padding:8px;text-align:center;color:#64748b;">Nenhuma despesa no período</td></tr>'}
            <tr class="section-row"><td colspan="3">(=) RESULTADO OPERACIONAL LÍQUIDO</td><td style="text-align:right;">${escapeHtml(formatBRL(dre.resultadoLiquido))}</td><td style="text-align:right;">${dre.margemLiquidaPct.toFixed(1)}%</td></tr>
          </tbody>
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
      {/* Filtros do DRE */}
      <div className="glass-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-on-surface flex items-center gap-2">
              <Calculator size={18} className="text-primary" />
              DRE Gerencial (Demonstrativo de Resultado)
            </h3>
            <p className="text-xs text-on-surface-variant">
              Consolidação automática por Plano de Contas (4.xx Receitas e 3.xx Despesas) e Centro de Custo.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-surface-variant bg-surface-variant/20 p-1">
              <button
                type="button"
                onClick={() => setRegime('caixa')}
                className={cn(
                  'px-3 py-1.5 rounded-md text-xs font-bold transition',
                  regime === 'caixa'
                    ? 'bg-primary text-background shadow'
                    : 'text-on-surface-variant hover:text-on-surface'
                )}
              >
                Regime de Caixa (Pagos)
              </button>
              <button
                type="button"
                onClick={() => setRegime('competencia')}
                className={cn(
                  'px-3 py-1.5 rounded-md text-xs font-bold transition',
                  regime === 'competencia'
                    ? 'bg-primary text-background shadow'
                    : 'text-on-surface-variant hover:text-on-surface'
                )}
              >
                Competência (Vencimento)
              </button>
            </div>
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-primary/10 text-primary border border-primary/20 text-xs font-bold hover:bg-primary/20 transition"
            >
              <Printer size={14} /> Imprimir / PDF
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Ano</label>
            <select
              value={year}
              onChange={(e) => setYear(e.target.value)}
              className="w-full bg-surface-variant/30 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
            >
              {years.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[10px] font-bold uppercase text-on-surface-variant mb-1">Mês</label>
            <select
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="w-full bg-surface-variant/30 border border-surface-variant rounded-lg px-3 py-2 text-xs text-on-surface outline-none focus:border-primary"
            >
              {MONTHS.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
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

      {/* KPIs do DRE */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="glass-card p-5 border-l-4 border-emerald-500">
          <div className="flex items-center justify-between text-xs text-on-surface-variant uppercase font-bold">
            <span>(+) Receitas</span>
            <TrendingUp size={16} className="text-emerald-400" />
          </div>
          <p className="text-2xl font-black text-emerald-400 mt-2">{formatBRL(dre.totalReceitas)}</p>
          <p className="text-[11px] text-on-surface-variant mt-1">{dre.receitasPorConta.length} conta(s) com movimento</p>
        </div>

        <div className="glass-card p-5 border-l-4 border-rose-500">
          <div className="flex items-center justify-between text-xs text-on-surface-variant uppercase font-bold">
            <span>(-) Despesas</span>
            <TrendingDown size={16} className="text-rose-400" />
          </div>
          <p className="text-2xl font-black text-rose-400 mt-2">{formatBRL(dre.totalDespesas)}</p>
          <p className="text-[11px] text-on-surface-variant mt-1">{dre.despesasPorConta.length} conta(s) com movimento</p>
        </div>

        <div className={cn('glass-card p-5 border-l-4', dre.resultadoLiquido >= 0 ? 'border-primary' : 'border-amber-500')}>
          <div className="flex items-center justify-between text-xs text-on-surface-variant uppercase font-bold">
            <span>(=) Resultado Líquido</span>
            <Calculator size={16} className="text-primary" />
          </div>
          <p className={cn('text-2xl font-black mt-2', dre.resultadoLiquido >= 0 ? 'text-emerald-400' : 'text-rose-400')}>
            {formatBRL(dre.resultadoLiquido)}
          </p>
          <p className="text-[11px] text-on-surface-variant mt-1">
            {dre.resultadoLiquido >= 0 ? 'Superávit no período' : 'Déficit no período'}
          </p>
        </div>

        <div className="glass-card p-5 border-l-4 border-sky-500">
          <div className="flex items-center justify-between text-xs text-on-surface-variant uppercase font-bold">
            <span>Margem Líquida</span>
            <Layers size={16} className="text-sky-400" />
          </div>
          <p className={cn('text-2xl font-black mt-2', dre.margemLiquidaPct >= 0 ? 'text-sky-400' : 'text-rose-400')}>
            {dre.margemLiquidaPct.toFixed(1)}%
          </p>
          <p className="text-[11px] text-on-surface-variant mt-1">{dre.totalRegistros} lançamento(s) analisados</p>
        </div>
      </div>

      {loading ? (
        <div className="glass-card p-12 flex items-center justify-center gap-3 text-on-surface-variant">
          <Loader2 size={22} className="animate-spin text-primary" />
          <span className="text-sm font-medium">Calculando DRE Gerencial...</span>
        </div>
      ) : (
        <>
          {/* Tabela Estruturada do DRE */}
          <div className="glass-card overflow-hidden">
            <div className="px-5 py-3.5 border-b border-surface-variant flex items-center justify-between">
              <h4 className="text-xs font-black uppercase tracking-wider text-on-surface">
                Demonstrativo por Conta Contábil
              </h4>
              <span className="text-[11px] text-on-surface-variant">
                % AV = Participação sobre a Receita Total
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-surface-variant text-[10px] font-black uppercase text-on-surface-variant bg-surface-variant/20">
                    <th className="px-4 py-3">Código</th>
                    <th className="px-4 py-3">Conta Contábil</th>
                    <th className="px-4 py-3 text-center">Qtd</th>
                    <th className="px-4 py-3 text-right">Valor</th>
                    <th className="px-4 py-3 text-right">% AV</th>
                  </tr>
                </thead>
                <tbody className="text-xs divide-y divide-surface-variant/40">
                  <tr className="bg-emerald-500/10 font-bold text-emerald-400">
                    <td colSpan={3} className="px-4 py-2.5 uppercase tracking-wide">(+) Receitas Operacionais</td>
                    <td className="px-4 py-2.5 text-right font-black">{formatBRL(dre.totalReceitas)}</td>
                    <td className="px-4 py-2.5 text-right font-black">{dre.totalReceitas > 0 ? '100,0%' : '0,0%'}</td>
                  </tr>
                  {dre.receitasPorConta.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-4 text-center text-on-surface-variant">
                        Nenhuma receita encontrada neste filtro.
                      </td>
                    </tr>
                  ) : (
                    dre.receitasPorConta.map((item) => (
                      <tr key={item.key} className="hover:bg-white/5 transition">
                        <td className="px-4 py-2.5 font-mono text-on-surface-variant">{item.codigo}</td>
                        <td className="px-4 py-2.5 text-on-surface font-medium">{item.nome}</td>
                        <td className="px-4 py-2.5 text-center text-on-surface-variant">{item.quantidade}</td>
                        <td className="px-4 py-2.5 text-right font-bold text-emerald-400">{formatBRL(item.total)}</td>
                        <td className="px-4 py-2.5 text-right text-on-surface-variant">{item.percentualReceita.toFixed(1)}%</td>
                      </tr>
                    ))
                  )}

                  <tr className="bg-rose-500/10 font-bold text-rose-400">
                    <td colSpan={3} className="px-4 py-2.5 uppercase tracking-wide">(-) Despesas Operacionais</td>
                    <td className="px-4 py-2.5 text-right font-black">{formatBRL(dre.totalDespesas)}</td>
                    <td className="px-4 py-2.5 text-right font-black">
                      {dre.totalReceitas > 0 ? `${((dre.totalDespesas / dre.totalReceitas) * 100).toFixed(1)}%` : '—'}
                    </td>
                  </tr>
                  {dre.despesasPorConta.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-4 text-center text-on-surface-variant">
                        Nenhuma despesa encontrada neste filtro.
                      </td>
                    </tr>
                  ) : (
                    dre.despesasPorConta.map((item) => (
                      <tr key={item.key} className="hover:bg-white/5 transition">
                        <td className="px-4 py-2.5 font-mono text-on-surface-variant">{item.codigo}</td>
                        <td className="px-4 py-2.5 text-on-surface font-medium">{item.nome}</td>
                        <td className="px-4 py-2.5 text-center text-on-surface-variant">{item.quantidade}</td>
                        <td className="px-4 py-2.5 text-right font-bold text-rose-400">{formatBRL(item.total)}</td>
                        <td className="px-4 py-2.5 text-right text-on-surface-variant">{item.percentualReceita.toFixed(1)}%</td>
                      </tr>
                    ))
                  )}

                  <tr className="bg-primary/15 font-black text-on-surface text-sm">
                    <td colSpan={3} className="px-4 py-3 uppercase tracking-wide">(=) Resultado Operacional Líquido</td>
                    <td className={cn('px-4 py-3 text-right', dre.resultadoLiquido >= 0 ? 'text-emerald-400' : 'text-rose-400')}>
                      {formatBRL(dre.resultadoLiquido)}
                    </td>
                    <td className="px-4 py-3 text-right">{dre.margemLiquidaPct.toFixed(1)}%</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Resultado por Centro de Custo */}
          {dre.porCentroCusto.length > 0 && (
            <div className="glass-card overflow-hidden">
              <div className="px-5 py-3.5 border-b border-surface-variant">
                <h4 className="text-xs font-black uppercase tracking-wider text-on-surface">
                  Resultado por Centro de Custo / Unidade
                </h4>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-surface-variant text-[10px] font-black uppercase text-on-surface-variant bg-surface-variant/20">
                      <th className="px-4 py-3">Código</th>
                      <th className="px-4 py-3">Centro de Custo</th>
                      <th className="px-4 py-3 text-center">Lançamentos</th>
                      <th className="px-4 py-3 text-right">Receitas</th>
                      <th className="px-4 py-3 text-right">Despesas</th>
                      <th className="px-4 py-3 text-right">Resultado</th>
                    </tr>
                  </thead>
                  <tbody className="text-xs divide-y divide-surface-variant/40">
                    {dre.porCentroCusto.map((row) => (
                      <tr key={row.centroCustoId ?? 'SEM_CC'} className="hover:bg-white/5 transition">
                        <td className="px-4 py-2.5 font-mono text-primary font-bold">{row.codigo}</td>
                        <td className="px-4 py-2.5 text-on-surface font-medium">{row.nome}</td>
                        <td className="px-4 py-2.5 text-center text-on-surface-variant">{row.quantidade}</td>
                        <td className="px-4 py-2.5 text-right text-emerald-400 font-semibold">{formatBRL(row.receitas)}</td>
                        <td className="px-4 py-2.5 text-right text-rose-400 font-semibold">{formatBRL(row.despesas)}</td>
                        <td className={cn('px-4 py-2.5 text-right font-black', row.resultado >= 0 ? 'text-emerald-400' : 'text-rose-400')}>
                          {formatBRL(row.resultado)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
