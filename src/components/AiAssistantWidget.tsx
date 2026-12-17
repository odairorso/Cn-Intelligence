import React, { useState, useRef, useEffect } from 'react';
import { Sparkles, X, Send, Loader2, Trash2 } from 'lucide-react';
import { api } from '../api';
import { cn } from '../lib/utils';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  model?: string;
}

const QUICK_PROMPTS = [
  'Faça um resumo executivo do mês atual',
  'O que está vencido e precisa de atenção urgente?',
  'Onde estamos gastando mais este ano?',
  'Quais são os vencimentos dos próximos 7 dias?',
];

export const AiAssistantWidget: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Olá! Sou o Assistente IA do CN Financeiro, conectado em tempo real ao banco de dados. Pergunte sobre saldos, vencimentos, maiores gastos ou clique em um atalho abaixo.',
    },
  ]);

  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, open, loading]);

  const sendQuestion = async (text: string) => {
    const clean = text.trim();
    if (!clean || loading) return;

    const userMsg: ChatMessage = { id: `u-${Date.now()}`, role: 'user', text: clean };
    const nextHistory = [...messages.slice(-6), userMsg].map((m) => ({ role: m.role, text: m.text }));
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    try {
      const res = await api.askAiAssistant(clean, nextHistory);
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: res.answer,
          model: res.model,
        },
      ]);
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          text: err?.message || 'Não foi possível consultar o assistente agora. Tente novamente.',
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      {/* Botão flutuante */}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          title="Abrir Assistente Financeiro IA"
          className="fixed bottom-20 lg:bottom-6 right-5 z-[120] inline-flex items-center gap-2 px-4 py-3 rounded-full bg-primary text-background font-black text-xs uppercase tracking-wider shadow-2xl shadow-primary/30 hover:scale-105 transition"
        >
          <Sparkles size={16} />
          <span className="hidden sm:inline">Assistente IA</span>
        </button>
      )}

      {/* Painel do Assistente */}
      {open && (
        <div className="fixed bottom-4 right-4 z-[140] w-[calc(100vw-2rem)] sm:w-[420px] h-[560px] max-h-[82vh] flex flex-col rounded-2xl border border-white/15 bg-[#101522] shadow-[0_20px_60px_rgba(0,0,0,0.65)] overflow-hidden">
          {/* Header */}
          <div className="px-4 py-3 border-b border-white/10 bg-[#161d2f] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-primary/15 border border-primary/30 flex items-center justify-center text-primary">
                <Sparkles size={16} />
              </div>
              <div>
                <h4 className="text-xs font-black uppercase tracking-wider text-white">Assistente IA CN</h4>
                <p className="text-[10px] text-emerald-400 font-semibold">Conectado aos dados reais</p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  setMessages([
                    {
                      id: 'welcome-reset',
                      role: 'assistant',
                      text: 'Conversa limpa! Como posso ajudar na análise financeira agora?',
                    },
                  ])
                }
                title="Limpar conversa"
                className="p-1.5 rounded-lg text-on-surface-variant hover:text-white hover:bg-white/10 transition"
              >
                <Trash2 size={14} />
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                title="Fechar"
                className="p-1.5 rounded-lg text-on-surface-variant hover:text-white hover:bg-white/10 transition"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          {/* Atalhos rápidos */}
          <div className="px-3 py-2 border-b border-white/10 flex gap-1.5 overflow-x-auto bg-[#0d121d]">
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={loading}
                onClick={() => sendQuestion(q)}
                className="shrink-0 px-2.5 py-1 rounded-full text-[10px] font-semibold bg-white/5 hover:bg-primary/20 text-on-surface-variant hover:text-primary border border-white/10 transition disabled:opacity-50"
              >
                {q}
              </button>
            ))}
          </div>

          {/* Mensagens */}
          <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
            {messages.map((m) => (
              <div
                key={m.id}
                className={cn(
                  'max-w-[90%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap',
                  m.role === 'user'
                    ? 'ml-auto bg-primary text-background font-semibold'
                    : 'mr-auto bg-[#1a2236] text-slate-100 border border-white/10'
                )}
              >
                {m.text}
                {m.model && (
                  <div className="mt-1.5 text-[9px] text-slate-400 font-mono">
                    via {m.model}
                  </div>
                )}
              </div>
            ))}
            {loading && (
              <div className="mr-auto bg-[#1a2236] text-slate-300 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs inline-flex items-center gap-2">
                <Loader2 size={13} className="animate-spin text-primary" />
                Consultando banco e analisando...
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendQuestion(input);
            }}
            className="p-3 border-t border-white/10 bg-[#141a29] flex items-center gap-2"
          >
            <input
              type="text"
              placeholder="Pergunte sobre caixa, contas, fornecedores..."
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={loading}
              className="flex-1 bg-[#0b101a] border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-500 outline-none focus:border-primary"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              className="p-2.5 rounded-xl bg-primary text-background hover:opacity-90 transition disabled:opacity-40"
              title="Enviar"
            >
              <Send size={14} />
            </button>
          </form>
        </div>
      )}
    </>
  );
};
