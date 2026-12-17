# CN Financeiro (Fluxo de Caixa - Grupo CN)

- **Banco de dados:** usar exclusivamente o MCP `supabase-cn` (`pfrxigqbslzaflddxxww`).
- **Tabela de contas contábeis:** `public.contas_contabeis` (`3.xx` = `DESPESA`, `4.xx` = `RECEITA`).
- **Módulos ativos:** Centros de Custo (`centros_custo`), DRE Gerencial (Caixa/Competência), Relatório de Vencimentos (Aging), Lançamentos Recorrentes (`recorrencias`), Conciliação OFX (`conciliado_ofx`, `ofx_fitid`), RBAC (`admin`, `financeiro`, `consulta`), Auditoria (`audit_logs`) e Assistente IA interno (`/api?route=ai-assistant`).
- **Skill operacional do projeto:** `.agent/skills/cn-financeiro-ops/SKILL.md` (Multiagente + MCP + Loop Planeja → Age → Corrige).
- **Validação obrigatória antes de publicar:** sempre rodar `npm run lint`, `npm run test:all` e `npm run build`.
