import React, { useState, useEffect, useCallback } from 'react';
import { Lock, Unlock, RefreshCw, CheckCircle2, AlertTriangle, Plus, ShieldCheck, Zap, Landmark, Target, Wallet } from 'lucide-react';

const fmtBRL = (n: number) =>
  Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

interface Props {
  banks: { id: string; nome: string }[];
  companyOptions: string[];
  contasContabeis: { id: number; codigo: string; nome: string; tipo: string }[];
  showNotification: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

type Section = 'fechamento' | 'regras' | 'orcamento' | 'emprestimos' | 'receitas';

const apiJson = async (url: string, options?: RequestInit) => {
  const res = await fetch(url, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
  return data;
};

export default function ControleTab({ banks, companyOptions, contasContabeis, showNotification }: Props) {
  const [section, setSection] = useState<Section>('fechamento');
  const [loading, setLoading] = useState(false);

  const now = new Date();
  const [ano] = useState(now.getFullYear());
  const [mes] = useState(now.getMonth() + 1);

  const [fechamentos, setFechamentos] = useState<any[]>([]);
  const [diagnostico, setDiagnostico] = useState<any>(null);
  const [pendencias, setPendencias] = useState<any[]>([]);
  const [regras, setRegras] = useState<any[]>([]);
  const [orcamentos, setOrcamentos] = useState<any[]>([]);
  const [emprestimos, setEmprestimos] = useState<any>({ contratos: [], resumo: null });
  const [ucs, setUcs] = useState<any[]>([]);
  const [metasReceita, setMetasReceita] = useState<any[]>([]);

  // Quick forms
  const [fBanco, setFBanco] = useState('');
  const [fData, setFData] = useState(now.toISOString().slice(0, 10));
  const [fSaldo, setFSaldo] = useState('');

  const [rBanco, setRBanco] = useState('');
  const [rForn, setRForn] = useState('');
  const [rEmp, setREmp] = useState(companyOptions[0] || 'CN');
  const [rConta, setRConta] = useState('');

  const [oEmp, setOEmp] = useState(companyOptions[0] || 'CN');
  const [oConta, setOConta] = useState('');
  const [oValor, setOValor] = useState('');

  const [eNome, setENome] = useState('');
  const [eBanco, setEBanco] = useState('');
  const [eEmp, setEEmp] = useState(companyOptions[0] || 'CN');
  const [eParcela, setEParcela] = useState('');
  const [eDia, setEDia] = useState('28');
  const [eTotal, setETotal] = useState('24');

  const [uCodigo, setUCodigo] = useState('');
  const [uForn, setUForn] = useState('Energisa');
  const [uEmp, setUEmp] = useState(companyOptions[0] || 'CN');
  const [uEnd, setUEnd] = useState('');

  const [mEmp, setMEmp] = useState(companyOptions[0] || 'CN');
  const [mValor, setMValor] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [fRes, dRes, pRes, rRes, oRes, eRes, uRes, mRes] = await Promise.allSettled([
        apiJson('/api?route=muse-fechamentos'),
        apiJson('/api?route=muse-diagnostico'),
        apiJson('/api?route=muse-pendencias&status=ABERTA'),
        apiJson('/api?route=muse-regras&todas=true'),
        apiJson(`/api?route=muse-orcamentos&ano=${ano}&mes=${mes}`),
        apiJson(`/api?route=muse-emprestimos&ano=${ano}&mes=${mes}`),
        apiJson('/api?route=muse-ucs'),
        apiJson(`/api?route=muse-metas-receita&ano=${ano}&mes=${mes}`),
      ]);
      if (fRes.status === 'fulfilled') setFechamentos(fRes.value.fechamentos || []);
      if (dRes.status === 'fulfilled') setDiagnostico(dRes.value);
      if (pRes.status === 'fulfilled') setPendencias(pRes.value.pendencias || []);
      if (rRes.status === 'fulfilled') setRegras(rRes.value.regras || []);
      if (oRes.status === 'fulfilled') setOrcamentos(oRes.value.itens || []);
      if (eRes.status === 'fulfilled') setEmprestimos(eRes.value);
      if (uRes.status === 'fulfilled') setUcs(uRes.value.unidades || []);
      if (mRes.status === 'fulfilled') setMetasReceita(mRes.value.unidades || []);
    } finally {
      setLoading(false);
    }
  }, [ano, mes]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleFecharBanco = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fBanco || !fData || fSaldo === '') return;
    try {
      const step1 = await apiJson('/api?route=muse-fechar-banco', {
        method: 'POST',
        body: JSON.stringify({ banco: fBanco, data_corte: fData, saldo_banco: Number(fSaldo) }),
      });
      if (step1.codigo_confirmacao) {
        const diff = Number(step1.alvo?.diferenca || 0);
        const ok = window.confirm(
          `Confirmar fechamento de ${fBanco} até ${fData}?\nSaldo banco: ${fmtBRL(Number(fSaldo))}\nSaldo sistema: ${fmtBRL(Number(step1.alvo?.saldo_sistema || 0))}\nDiferença: ${fmtBRL(diff)}`
        );
        if (!ok) return;
        await apiJson('/api?route=muse-fechar-banco', {
          method: 'POST',
          body: JSON.stringify({
            banco: fBanco,
            data_corte: fData,
            saldo_banco: Number(fSaldo),
            confirmacao: true,
            codigo_confirmacao: step1.codigo_confirmacao,
          }),
        });
        showNotification(`Banco ${fBanco} fechado até ${fData}!`, 'success');
        setFSaldo('');
        loadAll();
      }
    } catch (err: any) {
      showNotification(err.message, 'error');
    }
  };

  const handleReabrirBanco = async (bancoNome: string) => {
    const motivo = window.prompt(`Informe o motivo para reabrir o banco ${bancoNome}:`);
    if (!motivo || motivo.trim().length < 5) return;
    try {
      const step1 = await apiJson('/api?route=muse-reabrir-banco', {
        method: 'POST',
        body: JSON.stringify({ banco: bancoNome, motivo: motivo.trim() }),
      });
      if (step1.codigo_confirmacao) {
        await apiJson('/api?route=muse-reabrir-banco', {
          method: 'POST',
          body: JSON.stringify({
            banco: bancoNome,
            motivo: motivo.trim(),
            confirmacao: true,
            codigo_confirmacao: step1.codigo_confirmacao,
          }),
        });
        showNotification(`Período de ${bancoNome} reaberto!`, 'warning');
        loadAll();
      }
    } catch (err: any) {
      showNotification(err.message, 'error');
    }
  };

  const handleResolverPendencia = async (id: string, status: 'RESOLVIDA' | 'IGNORADA') => {
    try {
      await apiJson('/api?route=muse-resolver-pendencia', {
        method: 'POST',
        body: JSON.stringify({ id, acao: 'resolver', status }),
      });
      showNotification('Pendência atualizada!', 'success');
      loadAll();
    } catch (err: any) {
      showNotification(err.message, 'error');
    }
  };

  const handleToggleRegra = async (id: string, ativa: boolean) => {
    try {
      await apiJson('/api?route=muse-salvar-regra', {
        method: 'POST',
        body: JSON.stringify({ id, acao: 'alterar_status', ativa }),
      });
      showNotification(ativa ? 'Regra ativada!' : 'Regra desativada!', 'info');
      loadAll();
    } catch (err: any) {
      showNotification(err.message, 'error');
    }
  };

  const handleCriarRegra = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rForn || !rEmp || !rConta) return;
    try {
      await apiJson('/api?route=muse-salvar-regra', {
        method: 'POST',
        body: JSON.stringify({ banco: rBanco || null, fornecedor: rForn, empresa: rEmp, conta_contabil: rConta }),
      });
      showNotification('Regra salva para Muse e Telegram!', 'success');
      setRForn('');
      loadAll();
    } catch (err: any) {
      showNotification(err.message, 'error');
    }
  };

  const handleSalvarOrcamento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!oEmp || !oConta || oValor === '') return;
    try {
      await apiJson('/api?route=muse-salvar-orcamento', {
        method: 'POST',
        body: JSON.stringify({ ano, mes, empresa: oEmp, conta_contabil: oConta, valor_orcado: Number(oValor) }),
      });
      showNotification('Orçamento mensal salvo!', 'success');
      setOValor('');
      loadAll();
    } catch (err: any) {
      showNotification(err.message, 'error');
    }
  };

  const handleSalvarEmprestimo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!eNome || !eBanco || !eParcela) return;
    try {
      await apiJson('/api?route=muse-salvar-emprestimo', {
        method: 'POST',
        body: JSON.stringify({
          nome: eNome,
          banco_nome: eBanco,
          empresa: eEmp,
          valor_parcela: Number(eParcela),
          dia_debito: Number(eDia),
          total_parcelas: Number(eTotal),
        }),
      });
      showNotification('Contrato de empréstimo cadastrado!', 'success');
      setENome('');
      setEParcela('');
      loadAll();
    } catch (err: any) {
      showNotification(err.message, 'error');
    }
  };

  const handleSalvarUc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uCodigo || !uForn) return;
    try {
      await apiJson('/api?route=muse-salvar-uc', {
        method: 'POST',
        body: JSON.stringify({ codigo_uc: uCodigo, fornecedor: uForn, empresa: uEmp, endereco: uEnd }),
      });
      showNotification('Unidade Consumidora salva!', 'success');
      setUCodigo('');
      setUEnd('');
      loadAll();
    } catch (err: any) {
      showNotification(err.message, 'error');
    }
  };

  const handleSalvarMetaReceita = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mEmp || mValor === '') return;
    try {
      await apiJson('/api?route=muse-salvar-meta-receita', {
        method: 'POST',
        body: JSON.stringify({ ano, mes, empresa: mEmp, valor_previsto: Number(mValor) }),
      });
      showNotification('Meta de receita salva!', 'success');
      setMValor('');
      loadAll();
    } catch (err: any) {
      showNotification(err.message, 'error');
    }
  };

  const navItems: { id: Section; label: string; icon: React.ReactNode }[] = [
    { id: 'fechamento', label: 'Fechamento & Saúde', icon: <ShieldCheck size={15} /> },
    { id: 'regras', label: `Pendências (${pendencias.length}) & Regras`, icon: <CheckCircle2 size={15} /> },
    { id: 'orcamento', label: 'Orçado x Realizado', icon: <Wallet size={15} /> },
    { id: 'emprestimos', label: 'Empréstimos & UCs', icon: <Landmark size={15} /> },
    { id: 'receitas', label: 'Receitas por Unidade', icon: <Target size={15} /> },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {navItems.map((n) => (
            <button
              key={n.id}
              onClick={() => setSection(n.id)}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition ${
                section === n.id
                  ? 'bg-primary text-background shadow-md'
                  : 'bg-surface-variant/40 text-on-surface-variant hover:bg-surface-variant/70'
              }`}
            >
              {n.icon}
              {n.label}
            </button>
          ))}
        </div>
        <button
          onClick={loadAll}
          disabled={loading}
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-surface-variant/40 hover:bg-surface-variant/70 text-xs font-bold text-on-surface transition"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          Atualizar
        </button>
      </div>

      {/* 1. FECHAMENTO & DIAGNÓSTICO */}
      {section === 'fechamento' && (
        <div className="space-y-6">
          {diagnostico?.resumo && (
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div className="glass-card p-4">
                <p className="text-[11px] uppercase text-on-surface-variant font-bold">Sem Conta Contábil</p>
                <p className={`text-2xl font-black mt-1 ${diagnostico.resumo.lancamentos_sem_conta_contabil > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                  {diagnostico.resumo.lancamentos_sem_conta_contabil}
                </p>
              </div>
              <div className="glass-card p-4">
                <p className="text-[11px] uppercase text-on-surface-variant font-bold">Fornecedores Duplicados</p>
                <p className={`text-2xl font-black mt-1 ${diagnostico.resumo.fornecedores_duplicados > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                  {diagnostico.resumo.fornecedores_duplicados}
                </p>
              </div>
              <div className="glass-card p-4">
                <p className="text-[11px] uppercase text-on-surface-variant font-bold">Extratos em Aberto</p>
                <p className="text-2xl font-black mt-1 text-sky-400">{diagnostico.resumo.sessoes_extrato_em_aberto}</p>
              </div>
              <div className="glass-card p-4">
                <p className="text-[11px] uppercase text-on-surface-variant font-bold">Bancos Fechados</p>
                <p className="text-2xl font-black mt-1 text-emerald-400">{diagnostico.resumo.bancos_com_fechamento_ativo}</p>
              </div>
              <div className="glass-card p-4">
                <p className="text-[11px] uppercase text-on-surface-variant font-bold">Regras Ativas (IA)</p>
                <p className="text-2xl font-black mt-1 text-primary">{diagnostico.resumo.regras_classificacao_ativas}</p>
              </div>
            </div>
          )}

          <div className="glass-card p-5 space-y-4">
            <h3 className="text-sm font-black uppercase tracking-wider flex items-center gap-2">
              <Lock size={16} className="text-emerald-400" /> Fechamento Bancário (Trava Real no Postgres)
            </h3>
            <form onSubmit={handleFecharBanco} className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <select className="bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs" value={fBanco} onChange={(e) => setFBanco(e.target.value)} required>
                <option value="">Selecione o banco...</option>
                {banks.map((b) => <option key={b.id} value={b.nome}>{b.nome}</option>)}
              </select>
              <input type="date" className="bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs" value={fData} onChange={(e) => setFData(e.target.value)} required />
              <input type="number" step="0.01" placeholder="Saldo no banco (ex: -2000.00)" className="bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs" value={fSaldo} onChange={(e) => setFSaldo(e.target.value)} required />
              <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black uppercase">
                Travar Período
              </button>
            </form>

            <div className="divide-y divide-white/5">
              {fechamentos.map((f) => (
                <div key={f.id} className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2.5">
                    {f.status === 'FECHADO' ? <Lock size={15} className="text-emerald-400" /> : <Unlock size={15} className="text-slate-400" />}
                    <span className="font-bold text-on-surface">{f.banco_nome}</span>
                    <span className="text-on-surface-variant">até {f.data_corte}</span>
                    <span className="font-mono text-sky-300">Banco: {fmtBRL(Number(f.saldo_banco))}</span>
                    <span className="font-mono text-on-surface-variant">Dif: {fmtBRL(Number(f.diferenca))}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`px-2 py-0.5 rounded text-[10px] font-black uppercase ${f.status === 'FECHADO' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-white/5 text-slate-400'}`}>
                      {f.status}
                    </span>
                    {f.status === 'FECHADO' && (
                      <button onClick={() => handleReabrirBanco(f.banco_nome)} className="px-2.5 py-1 rounded bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 font-bold">
                        Reabrir
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {fechamentos.length === 0 && <p className="text-xs text-on-surface-variant py-3">Nenhum fechamento bancário registrado.</p>}
            </div>
          </div>
        </div>
      )}

      {/* 2. FILA DE PENDÊNCIAS & REGRAS */}
      {section === 'regras' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="glass-card p-5 space-y-4">
            <h3 className="text-sm font-black uppercase tracking-wider">Fila Única de Pendências (WhatsApp + Telegram + Site)</h3>
            <div className="divide-y divide-white/5">
              {pendencias.map((p) => (
                <div key={p.id} className="py-3 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="font-bold text-on-surface">{p.titulo}</p>
                    <p className="text-[11px] text-on-surface-variant">{p.tipo} · {p.banco_nome || 'Geral'} · via {p.origem_canal}</p>
                  </div>
                  <div className="flex gap-1.5">
                    <button onClick={() => handleResolverPendencia(p.id, 'RESOLVIDA')} className="px-2.5 py-1 rounded bg-emerald-500/20 text-emerald-300 font-bold">Resolver</button>
                    <button onClick={() => handleResolverPendencia(p.id, 'IGNORADA')} className="px-2.5 py-1 rounded bg-white/10 text-slate-300 font-bold">Ignorar</button>
                  </div>
                </div>
              ))}
              {pendencias.length === 0 && <p className="text-xs text-emerald-400 py-4">Nenhuma pendência aberta ✅</p>}
            </div>
          </div>

          <div className="glass-card p-5 space-y-4">
            <h3 className="text-sm font-black uppercase tracking-wider">Motor Único de Regras (Muse + Telegram)</h3>
            <form onSubmit={handleCriarRegra} className="grid grid-cols-2 gap-2">
              <select className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={rBanco} onChange={(e) => setRBanco(e.target.value)}>
                <option value="">Qualquer banco</option>
                {banks.map((b) => <option key={b.id} value={b.nome}>{b.nome}</option>)}
              </select>
              <input placeholder="Fornecedor (ex: ENERGISA MS)" className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={rForn} onChange={(e) => setRForn(e.target.value)} required />
              <select className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={rEmp} onChange={(e) => setREmp(e.target.value)}>
                {companyOptions.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <select className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={rConta} onChange={(e) => setRConta(e.target.value)} required>
                <option value="">Conta contábil...</option>
                {contasContabeis.map((c) => <option key={c.id} value={c.codigo}>{c.codigo} - {c.nome}</option>)}
              </select>
              <button type="submit" className="col-span-2 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-primary text-background text-xs font-black uppercase">
                <Plus size={14} /> Salvar Regra
              </button>
            </form>

            <div className="divide-y divide-white/5 max-h-72 overflow-y-auto">
              {regras.map((r) => (
                <div key={r.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <p className="font-bold">{r.fornecedor_nome} {r.somente_sugerir ? <span className="text-[10px] text-amber-400">(só sugere)</span> : null}</p>
                    <p className="text-[11px] text-on-surface-variant">{r.banco_nome || 'Todos bancos'} → {r.empresa} · {r.conta_codigo} {r.conta_nome}</p>
                  </div>
                  <button
                    onClick={() => handleToggleRegra(r.id, !r.ativa)}
                    className={`px-2.5 py-1 rounded text-[10px] font-black uppercase ${r.ativa ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-slate-400'}`}
                  >
                    {r.ativa ? 'Ativa' : 'Inativa'}
                  </button>
                </div>
              ))}
              {regras.length === 0 && <p className="text-xs text-on-surface-variant py-3">Nenhuma regra cadastrada ainda.</p>}
            </div>
          </div>
        </div>
      )}

      {/* 3. ORÇADO X REALIZADO */}
      {section === 'orcamento' && (
        <div className="glass-card p-5 space-y-4">
          <h3 className="text-sm font-black uppercase tracking-wider">Orçado x Realizado ({String(mes).padStart(2, '0')}/{ano})</h3>
          <form onSubmit={handleSalvarOrcamento} className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <select className="bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs" value={oEmp} onChange={(e) => setOEmp(e.target.value)}>
              {companyOptions.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select className="bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs" value={oConta} onChange={(e) => setOConta(e.target.value)} required>
              <option value="">Conta contábil...</option>
              {contasContabeis.map((c) => <option key={c.id} value={c.codigo}>{c.codigo} - {c.nome}</option>)}
            </select>
            <input type="number" step="0.01" placeholder="Teto mensal (R$)" className="bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs" value={oValor} onChange={(e) => setOValor(e.target.value)} required />
            <button type="submit" className="px-4 py-2 rounded-lg bg-primary text-background text-xs font-black uppercase">Salvar Orçamento</button>
          </form>

          <div className="space-y-3">
            {orcamentos.map((o) => {
              const barColor = o.status_alerta === 'ESTOURADO' ? 'bg-red-500' : o.status_alerta === 'ATENCAO' ? 'bg-amber-400' : 'bg-emerald-500';
              return (
                <div key={o.id} className="p-3 rounded-lg bg-white/5 space-y-1.5">
                  <div className="flex justify-between text-xs">
                    <span className="font-bold">{o.empresa} — {o.conta}</span>
                    <span className="font-mono">{fmtBRL(o.valor_realizado)} / {fmtBRL(o.valor_orcado)} ({o.percentual_usado}%)</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
                    <div className={`h-full ${barColor}`} style={{ width: `${Math.min(100, o.percentual_usado)}%` }} />
                  </div>
                </div>
              );
            })}
            {orcamentos.length === 0 && <p className="text-xs text-on-surface-variant py-3">Nenhum orçamento cadastrado para este mês.</p>}
          </div>
        </div>
      )}

      {/* 4. EMPRÉSTIMOS & UCS DE CONSUMO */}
      {section === 'emprestimos' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="glass-card p-5 space-y-4">
            <h3 className="text-sm font-black uppercase tracking-wider flex items-center gap-2"><Landmark size={15} /> Mapa de Empréstimos & Juros</h3>
            {emprestimos.resumo && (
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="p-3 rounded-lg bg-white/5">
                  <p className="text-on-surface-variant">Parcelas/mês</p>
                  <p className="text-base font-black text-amber-300">{fmtBRL(emprestimos.resumo.compromisso_mensal_parcelas)}</p>
                </div>
                <div className="p-3 rounded-lg bg-white/5">
                  <p className="text-on-surface-variant">Tarifas + IOF (mês)</p>
                  <p className="text-base font-black text-red-400">{fmtBRL(emprestimos.resumo.total_tarifas_iof_mes)}</p>
                </div>
              </div>
            )}
            <form onSubmit={handleSalvarEmprestimo} className="grid grid-cols-2 gap-2">
              <input placeholder="Nome (ex: Pronampe BB Cei)" className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={eNome} onChange={(e) => setENome(e.target.value)} required />
              <select className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={eBanco} onChange={(e) => setEBanco(e.target.value)} required>
                <option value="">Banco...</option>
                {banks.map((b) => <option key={b.id} value={b.nome}>{b.nome}</option>)}
              </select>
              <select className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={eEmp} onChange={(e) => setEEmp(e.target.value)}>
                {companyOptions.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <input type="number" step="0.01" placeholder="Valor parcela (R$)" className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={eParcela} onChange={(e) => setEParcela(e.target.value)} required />
              <input type="number" placeholder="Dia débito (1-31)" className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={eDia} onChange={(e) => setEDia(e.target.value)} required />
              <input type="number" placeholder="Total parcelas" className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={eTotal} onChange={(e) => setETotal(e.target.value)} required />
              <button type="submit" className="col-span-2 py-2 rounded-lg bg-primary text-background text-xs font-black uppercase">Cadastrar Contrato</button>
            </form>
            <div className="divide-y divide-white/5">
              {(emprestimos.contratos || []).map((c: any) => (
                <div key={c.id} className="py-2.5 flex justify-between text-xs">
                  <div>
                    <p className="font-bold">{c.nome} ({c.empresa})</p>
                    <p className="text-[11px] text-on-surface-variant">{c.banco_nome} · Dia {c.dia_debito} · {c.parcelas_pagas}/{c.total_parcelas} pagas</p>
                  </div>
                  <span className="font-mono font-bold text-amber-300">{fmtBRL(Number(c.valor_parcela))}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="glass-card p-5 space-y-4">
            <h3 className="text-sm font-black uppercase tracking-wider flex items-center gap-2"><Zap size={15} className="text-amber-400" /> Unidades Consumidoras (Energisa / Água)</h3>
            <form onSubmit={handleSalvarUc} className="grid grid-cols-2 gap-2">
              <input placeholder="Nº da UC (ex: 1.438.500.051-85)" className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={uCodigo} onChange={(e) => setUCodigo(e.target.value)} required />
              <input placeholder="Fornecedor (Energisa)" className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={uForn} onChange={(e) => setUForn(e.target.value)} required />
              <select className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={uEmp} onChange={(e) => setUEmp(e.target.value)}>
                {companyOptions.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <input placeholder="Endereço curto" className="bg-[#161b2a] border border-white/10 rounded-lg px-2.5 py-2 text-xs" value={uEnd} onChange={(e) => setUEnd(e.target.value)} />
              <button type="submit" className="col-span-2 py-2 rounded-lg bg-primary text-background text-xs font-black uppercase">Salvar UC</button>
            </form>
            <div className="divide-y divide-white/5">
              {ucs.map((u) => (
                <div key={u.id} className="py-2.5 flex justify-between text-xs">
                  <div>
                    <p className="font-bold">UC {u.codigo_uc} — {u.fornecedor}</p>
                    <p className="text-[11px] text-on-surface-variant">{u.empresa} · {u.endereco || 'Sem endereço'} · Alerta +{u.limite_variacao_pct}%</p>
                  </div>
                </div>
              ))}
              {ucs.length === 0 && <p className="text-xs text-on-surface-variant py-3">Nenhuma UC cadastrada ainda.</p>}
            </div>
          </div>
        </div>
      )}

      {/* 5. RECEITAS PREVISTAS X REALIZADAS POR UNIDADE */}
      {section === 'receitas' && (
        <div className="glass-card p-5 space-y-4">
          <h3 className="text-sm font-black uppercase tracking-wider flex items-center gap-2">
            <Target size={15} className="text-emerald-400" /> Receitas Previstas x Realizadas por Unidade ({String(mes).padStart(2, '0')}/{ano})
          </h3>
          <form onSubmit={handleSalvarMetaReceita} className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <select className="bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs" value={mEmp} onChange={(e) => setMEmp(e.target.value)}>
              {companyOptions.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <input type="number" step="0.01" placeholder="Receita prevista no mês (R$)" className="bg-[#161b2a] border border-white/10 rounded-lg px-3 py-2 text-xs" value={mValor} onChange={(e) => setMValor(e.target.value)} required />
            <button type="submit" className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black uppercase">Salvar Meta da Unidade</button>
          </form>

          <div className="space-y-3">
            {metasReceita.map((u, idx) => (
              <div key={u.id || idx} className="p-3 rounded-lg bg-white/5 space-y-1.5">
                <div className="flex flex-wrap justify-between text-xs gap-2">
                  <span className="font-bold">{u.empresa}</span>
                  <span className="font-mono">
                    Recebido: <strong className="text-emerald-400">{fmtBRL(u.valor_recebido)}</strong>
                    {u.valor_previsto > 0 ? ` / Previsto: ${fmtBRL(u.valor_previsto)} (${u.percentual_atingido}%) · Falta: ${fmtBRL(u.valor_faltante)}` : ' (sem meta)'}
                  </span>
                </div>
                {u.valor_previsto > 0 && (
                  <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
                    <div className="h-full bg-emerald-500" style={{ width: `${Math.min(100, u.percentual_atingido || 0)}%` }} />
                  </div>
                )}
              </div>
            ))}
            {metasReceita.length === 0 && (
              <p className="text-xs text-on-surface-variant flex items-center gap-1.5 py-2">
                <AlertTriangle size={14} /> Cadastre a meta mensal de cada unidade para acompanhar quanto falta receber.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
