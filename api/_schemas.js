import { z } from 'zod';

// Data real de calendário: o regex antigo aceitava 2026-99-99 e o Postgres
// respondia 500 em vez de 400. Round-trip por UTC evita 31/02, 29/02 em
// ano não bissexto etc.
const isCalendarDate = (v) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

export const TransactionSchema = z.object({
  uid: z.string(),
  fornecedor: z.string().min(1, "Fornecedor é obrigatório"),
  descricao: z.string().optional(),
  empresa: z.string().optional(),
  vencimento: z.string().refine(isCalendarDate, "Vencimento inválido (data real, YYYY-MM-DD)"),
  pagamento: z.string().refine(isCalendarDate, "Data de pagamento inválida (YYYY-MM-DD)").optional().nullable(),
  valor: z.coerce.number({ invalid_type_error: "Valor deve ser um número" }).finite("Valor inválido"),
  status: z.enum(['PENDENTE', 'PAGO', 'VENCIDO']).default('PENDENTE'),
  banco: z.string().optional().nullable(),
  tipo: z.enum(['RECEITA', 'DESPESA', 'TRANSFERENCIA']),
  numero_boleto: z.string().optional().nullable(),
  conta_contabil_id: z.coerce.number().finite("Conta contábil inválida").optional().nullable(),
  centro_custo_id: z.coerce.number().finite("Centro de custo inválido").optional().nullable(),
  conciliado_ofx: z.boolean().optional().nullable(),
  ofx_fitid: z.string().optional().nullable(),
  juros: z.coerce.number().finite("Juros inválido").optional().nullable(),
  lote_pagamento_id: z.string().uuid().optional().nullable(),
  lote_pagamento_descricao: z.string().max(255).optional().nullable(),
});

export const TransactionBatchSchema = z.array(TransactionSchema);

export const SupplierSchema = z.object({
  nome: z.string().min(1),
  cnpj: z.string().optional().nullable(),
  email: z.string().optional().nullable(),
  telefone: z.string().optional().nullable(),
  categoria: z.string().optional().nullable(),
  observacoes: z.string().optional().nullable(),
  uid: z.string(),
});

export const SupplierMergeSchema = z.object({
  uid: z.string(),
  target: z.string().min(1),
  aliases: z.array(z.string().min(1)).min(1),
});

// z.number() do zod aceita NaN; sem o refine, "abc" virava NaN e o Postgres
// gravava NULL no saldo/limite do banco (dinheiro do usuário).
const coercedMoney = (label) =>
  z.union([z.number(), z.string().transform((v) => Number(v))])
    .refine((v) => Number.isFinite(v), `${label} inválido`);

export const BankSchema = z.object({
  nome: z.string().min(1),
  agencia: z.string().optional().nullable(),
  conta: z.string().optional().nullable(),
  saldo: coercedMoney('Saldo'),
  limite: coercedMoney('Limite').optional().nullable(),
  cor: z.string().optional(),
  ativo: z.boolean().optional(),
  uid: z.string(),
});

export const ContaContabilSchema = z.object({
  uid: z.string(),
  codigo: z.string().min(1),
  nome: z.string().min(1),
  tipo: z.enum(['RECEITA', 'DESPESA']),
});

export const CentroCustoSchema = z.object({
  uid: z.string(),
  codigo: z.string().min(1),
  nome: z.string().min(1),
});

export const RecorrenciaSchema = z.object({
  uid: z.string(),
  fornecedor: z.string().min(1, "Fornecedor é obrigatório"),
  descricao: z.string().min(1, "Descrição é obrigatória"),
  empresa: z.string().optional().default('CN'),
  tipo: z.enum(['RECEITA', 'DESPESA']),
  valor: coercedMoney('Valor').refine((v) => v > 0, 'Valor deve ser maior que zero'),
  dia_vencimento: z.coerce.number().int().min(1).max(31),
  frequencia: z.enum(['MENSAL', 'QUINZENAL', 'ANUAL']).default('MENSAL'),
  conta_contabil_id: z.coerce.number().finite().optional().nullable(),
  centro_custo_id: z.coerce.number().finite().optional().nullable(),
  banco: z.string().optional().nullable(),
  ativo: z.boolean().optional().default(true),
});

export const ExtractBoletoSchema = z.object({
  text: z.string().max(100000, 'Texto muito grande').optional().nullable(),
  fileName: z.string().max(500, 'Nome de arquivo muito grande').optional().nullable(),
  // Base64 de PDF. A Vercel corta o corpo da requisição em ~4,5 MB, então o
  // limite real precisa ficar abaixo disso (base64 infla ~33%).
  pdfBase64: z.string().max(4_000_000, 'PDF muito grande (limite: 3MB)').optional().nullable(),
});

export const ExtractFolhaSchema = z.object({
  fileBase64: z.string().min(10, 'Arquivo vazio').max(4_000_000, 'Arquivo muito grande (limite: 3MB)'),
  mimeType: z.enum(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']),
  fileName: z.string().max(500).optional().nullable(),
});

export const SaveBoletoPatternSchema = z.object({
  uid: z.string(),
  cnpj: z.string().optional().nullable(),
  nome_beneficiario: z.string().optional().nullable(),
  fornecedor: z.string().min(1),
  descricao: z.string().optional().nullable(),
  empresa: z.string().optional().nullable(),
  tipo: z.string().optional().nullable(),
  conta_contabil_id: z.number().optional().nullable(),
});
