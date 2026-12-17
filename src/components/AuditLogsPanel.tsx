import React, { useEffect, useState } from 'react';
import { ShieldCheck, RefreshCw, Search, Loader2 } from 'lucide-react';
import type { AuditLogEntry } from '../types';
import { api } from '../api';
import { cn, formatBRL } from '../lib/utils';

const ACTION_BADGES: Record<string, { label: string; cls: string }> = {
  CREATE: { label: 'CRIAÇÃO', cls: 'bg-emerald-500/15 text-emerald-400' },
  CREATE_RECORRENTE: { label: 'RECORRENTE', cls: 'bg-sky-500/15 text-sky-400' },
  UPDATE: { label: 'EDIÇÃO / BAIXA', cls: 'bg-amber-500/15 text-amber-400' },
  DELETE: { label: 'EXCLUSÃO', cls: 'bg-rose-500/15 text-rose-400' },
};

export const AuditLogsPanel: React.FC = () => {
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [actionFilter, setActionFilter] = useState('TODOS');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');

  const loadLogs = async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.getAuditLogs({ action: actionFilter, search: search.trim() || undefined, limit: 100 });
      setLogs(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar log de auditoria.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(loadLogs, 200);
    return () => clearTimeout(t);
  }, [actionFilter, search]);

  const summarize = (entry: AuditLogEntry): string => {
    const d = entry.dados_novos || entry.dados_antigos || {};
    const parts: string[] = [];
    if (d.fornecedor) parts.push(String(d.fornecedor));
    if (d.descricao) parts.push(String(d.descricao).slice(0, 50));
    if (d.valor !== undefined && d.valor !== null) parts.push(formatBRL(Number(d.valor) || 0));
    if (d.status) parts.push(`[${d.status}]`);
    return parts.join(' • ') || entry.record_id || '—';
  };

  return (
    <div className="space-y-4 max-w-4xl mx-auto">
      <div className="glass-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ShieldCheck size={18} className="text-primary" />
          <div>
            <h4 className="text-sm font-bold text-on-surface">Log de Auditoria</h4>
            <p className="text-[11px] text-on-surface-variant">
              Rastreamento automático de criações, edições, baixas e exclusões de lançamentos.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-on-surface-variant" />
            <input
              type="text"
              placeholder="Buscar fornecedor, ID..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="bg-surface-variant/20 border border-surface-variant rounded-lg pl-8 pr-3 py-1.5 text-xs text-on-surface outline-none focus:border-primary"
            />
          </div>
          <select
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="bg-surface-variant/20 border border-surface-variant rounded-lg px-2.5 py-1.5 text-xs text-on-surface outline-none focus:border-primary"
          >
            <option value="TODOS">Todas as Ações</option>
            <option value="CREATE">Criações</option>
            <option value="CREATE_RECORRENTE">Recorrentes</option>
            <option value="UPDATE">Edições / Baixas</option>
            <option value="DELETE">Exclusões</option>
          </select>
          <button
            type="button"
            onClick={loadLogs}
            className="p-1.5 rounded-lg border border-surface-variant hover:bg-white/5 text-on-surface-variant"
            title="Atualizar"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {error && (
        <div className="glass-card p-3 text-xs text-rose-400 border border-rose-500/30">{error}</div>
      )}

      <div className="glass-card overflow-hidden">
        {loading && logs.length === 0 ? (
          <div className="p-8 flex items-center justify-center gap-2 text-xs text-on-surface-variant">
            <Loader2 size={16} className="animate-spin text-primary" /> Carregando auditoria...
          </div>
        ) : (
          <div className="overflow-x-auto max-h-96 overflow-y-auto">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-surface z-10">
                <tr className="border-b border-surface-variant text-[10px] font-black uppercase text-on-surface-variant">
                  <th className="px-4 py-2.5">Data / Hora</th>
                  <th className="px-4 py-2.5">Usuário</th>
                  <th className="px-4 py-2.5">Ação</th>
                  <th className="px-4 py-2.5">Detalhes do Registro</th>
                </tr>
              </thead>
              <tbody className="text-xs divide-y divide-surface-variant/40">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-on-surface-variant">
                      Nenhum registro de auditoria encontrado.
                    </td>
                  </tr>
                ) : (
                  logs.map((entry) => {
                    const badge = ACTION_BADGES[entry.action] || { label: entry.action, cls: 'bg-white/10 text-on-surface-variant' };
                    return (
                      <tr key={entry.id} className="hover:bg-white/5 transition">
                        <td className="px-4 py-2 font-mono text-[11px] text-on-surface-variant whitespace-nowrap">
                          {entry.created_at ? new Date(entry.created_at).toLocaleString('pt-BR') : '—'}
                        </td>
                        <td className="px-4 py-2 font-medium text-on-surface">{entry.user_uid}</td>
                        <td className="px-4 py-2">
                          <span className={cn('inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold', badge.cls)}>
                            {badge.label}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-on-surface-variant">{summarize(entry)}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
