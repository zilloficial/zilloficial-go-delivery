import type { FastifyRequest } from 'fastify';
import { z, type ZodSchema } from 'zod';
import { ApiError } from '../errors';

export function parseBody<T>(schema: ZodSchema<T>, req: FastifyRequest): T {
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    throw new ApiError(
      400, 'invalid_body',
      `Dados inválidos: ${parsed.error.issues.map((i) => i.path.join('.') || i.message).join(', ')}`,
    );
  }
  return parsed.data;
}

export const digits = (s: string) => s.replace(/\D/g, '');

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
