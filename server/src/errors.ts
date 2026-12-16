/**
 * Erros da API no formato { error: <código>, message }, preservando os códigos
 * que o front já conhece (src/lib/errors.ts) e os raise exception das funções SQL.
 */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message?: string) {
    super(message ?? code);
  }
}

// Status HTTP por código de regra de negócio vindo do Postgres.
const PG_CODE_STATUS: Record<string, number> = {
  not_authenticated: 401,
  forbidden_role: 403,
  invalid_credentials: 401,
  email_not_confirmed: 403,
  too_many_requests: 429,
  delivery_not_found: 404,
  offer_not_found: 404,
  quote_not_found: 404,
  courier_not_found: 404,
  quote_expired: 410,
  already_taken: 409,
  offer_expired: 409,
  delivery_cancelled: 409,
  courier_busy: 409,
  duplicate_request: 409,
  active_deliveries: 409,
  balance_pending: 409,
  integration_not_configured: 503,
  subscription_expired: 402,
  distance_too_long: 422,
  route_not_found: 422,
  forbidden_permission: 403,
  account_blocked: 403,
  email_in_use: 409,
  invite_not_found: 404,
  file_not_found: 404,
};

/** Converte um erro do pg (raise exception 'codigo' / constraints) em ApiError. */
export function mapPgError(e: unknown): unknown {
  const err = e as { code?: string; message?: string; constraint?: string };
  if (!err || typeof err.message !== 'string') return e;
  // unique_violation
  if (err.code === '23505') {
    if (err.constraint === 'users_email_uniq') {
      return new ApiError(409, 'email_already_registered', 'Este e-mail já tem uma conta. Faça login.');
    }
    if (err.constraint === 'profiles_cpf_role_uniq') {
      return new ApiError(409, 'duplicate_request', 'Este CPF já está cadastrado neste perfil.');
    }
    if (err.constraint === 'courier_vehicles_plate_uniq') {
      return new ApiError(409, 'duplicate_request', 'Esta placa já está cadastrada.');
    }
    return new ApiError(409, 'duplicate_request', 'Essa solicitação já foi registrada.');
  }
  // check_violation / invalid_text_representation (enum, data, uuid)
  if (err.code === '23514' || err.code === '22P02' || err.code === '22007') {
    return new ApiError(400, 'invalid_body', 'Dados inválidos. Confira os campos e tente novamente.');
  }
  // foreign_key_violation
  if (err.code === '23503') {
    return new ApiError(400, 'invalid_body', 'Referência inválida.');
  }
  // raise exception 'codigo' ou 'codigo: detalhe'
  const m = err.message.match(/^([a-z][a-z_]+)(?::\s*(.*))?$/);
  if (m) {
    const code = m[1];
    const known: Record<string, string> = {
      subscription_expired:
        'Sua assinatura está vencida. Regularize sua mensalidade para voltar a receber entregas.',
    };
    return new ApiError(PG_CODE_STATUS[code] ?? 400, code,
      known[code] ?? (m[2] ? `${code}: ${m[2]}` : code));
  }
  return e;
}
