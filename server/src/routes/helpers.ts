import type { FastifyRequest } from 'fastify';
import { z, type ZodSchema } from 'zod';
import { ApiError } from '../errors';

// Nomes dos campos em português para a mensagem de erro dizer o que
// corrigir (antes vazava o caminho técnico, ex.: "metadata.business_phone").
const FIELD_LABELS: Record<string, string> = {
  email: 'e-mail', password: 'senha', full_name: 'nome completo', cpf: 'CPF',
  phone: 'WhatsApp', birth_date: 'data de nascimento', trade_name: 'nome do estabelecimento',
  legal_name: 'razão social', cnpj: 'CNPJ', segment: 'segmento',
  what_sells: 'o que a loja vende', business_phone: 'telefone comercial',
  cep: 'CEP', street: 'rua', number: 'número', district: 'bairro', city: 'cidade',
  state: 'UF', complement: 'complemento', reference: 'ponto de referência',
  lat: 'ponto no mapa', lng: 'ponto no mapa', address: 'endereço de coleta',
  plate: 'placa', brand: 'marca', model: 'modelo', year: 'ano', color: 'cor',
  key: 'chave Pix', holder: 'titular da chave Pix', doc_type: 'documento',
  storage_path: 'arquivo do documento', cnh_expires_at: 'validade da CNH',
};

export function parseBody<T>(schema: ZodSchema<T>, req: FastifyRequest): T {
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((i) => {
      const last = String(i.path[i.path.length - 1] ?? '');
      return FIELD_LABELS[last] ?? 'dados informados';
    }))];
    throw new ApiError(
      400, 'invalid_body',
      `Confira ${fields.join(', ')} e tente novamente.`,
    );
  }
  return parsed.data;
}

export const digits = (s: string) => s.replace(/\D/g, '');

/**
 * Campo numérico OPCIONAL (CPF/CNPJ/telefone): vazio ou só máscara vira
 * "não informado" em vez de erro. O front manda '' nos opcionais não
 * preenchidos (ex.: telefone comercial do cadastro de lojista) e o schema
 * antigo recusava o cadastro inteiro por isso.
 */
export function optionalDigits(pattern: RegExp, check?: (v: string) => boolean) {
  const filled = check
    ? z.string().regex(pattern).refine(check)
    : z.string().regex(pattern);
  return z.union([
    z.null(),
    z.string().transform(digits)
      .pipe(z.union([z.literal('').transform(() => undefined), filled])),
  ]).optional();
}

export const uuidParam = (req: FastifyRequest, name = 'id'): string => {
  const v = (req.params as Record<string, string>)[name];
  if (!z.string().uuid().safeParse(v).success) throw new ApiError(404, 'delivery_not_found', 'Registro não encontrado.');
  return v;
};

export function pagination(req: FastifyRequest, defaultLimit = 50, maxLimit = 200): { limit: number; offset: number } {
  const q = req.query as Record<string, string | undefined>;
  const limit = Math.min(Math.max(Math.floor(Number(q.limit)) || defaultLimit, 1), maxLimit);
  const offset = Math.min(Math.max(Math.floor(Number(q.offset)) || 0, 0), 1_000_000);
  return { limit, offset };
}
