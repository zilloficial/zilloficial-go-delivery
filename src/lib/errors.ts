const MESSAGES: Record<string, string> = {
  not_authenticated: 'Sua sessão expirou. Entre novamente.',
  forbidden_role: 'Seu perfil não tem acesso a esta área.',
  invalid_credentials: 'E-mail ou senha incorretos.',
  email_already_registered: 'Este e-mail já possui cadastro.',
  user_already_exists: 'Este e-mail já possui cadastro.',
  weak_password: 'Senha fraca. Use pelo menos 8 caracteres, com letras e números.',
  invalid_token: 'Este link expirou ou já foi usado. Solicite um novo.',
  token_expired: 'Este link expirou. Solicite um novo.',
  validation_error: 'Confira os dados informados e tente novamente.',
  plate_already_registered: 'Esta placa já está cadastrada.',
  too_many_requests: 'Muitas tentativas. Aguarde um minuto e tente de novo.',
  integration_not_configured: 'Este recurso ainda não foi configurado.',
  payment_provider_error: 'O provedor de pagamento recusou a operação.',
  route_not_found: 'Não encontramos uma rota entre os endereços.',
  routes_error: 'Falha ao calcular a rota. Tente novamente.',
  distance_too_long: 'A distância passa do limite de 60 km.',
  quote_expired: 'A cotação expirou. Calcule novamente.',
  quote_not_found: 'Cotação não encontrada.',
  already_taken: 'Outro entregador aceitou primeiro.',
  offer_expired: 'Essa oferta expirou.',
  offer_not_found: 'Oferta não encontrada.',
  courier_busy: 'Você já tem uma entrega em andamento.',
  courier_not_available: 'Fique online para aceitar entregas.',
  courier_not_approved: 'Seu cadastro ainda está em análise.',
  cnh_expired: 'Sua CNH está vencida. Atualize o documento.',
  location_required: 'Precisamos da sua localização para ficar online.',
  cannot_cancel_at_stage: 'Esta entrega não pode mais ser cancelada. Após a coleta, use a devolução.',
  cannot_release_after_pickup: 'Após a coleta não é possível desistir. Registre uma ocorrência.',
  reason_required: 'Informe o motivo.',
  invalid_transition: 'Ação fora de ordem. Atualize a tela.',
  code_expired: 'O código expirou. Envie um novo.',
  code_attempts_exceeded: 'Limite de tentativas atingido. Use o comprovante por foto ou envie um novo código.',
  code_send_limit: 'Limite de envios de código atingido.',
  code_not_sent: 'Envie o código ao destinatário primeiro.',
  proof_not_uploaded: 'A foto ainda não terminou de enviar.',
  missing_vehicle: 'Cadastre os dados da moto.',
  missing_documents: 'Envie CNH, documento do veículo e selfie.',
  missing_pix: 'Informe sua chave Pix.',
  missing_avatar: 'Envie sua foto de perfil.',
  active_deliveries: 'Finalize as entregas em andamento antes.',
  balance_pending: 'Você ainda tem saldo a receber.',
  duplicate_request: 'Essa solicitação já foi registrada.',
  delivery_not_found: 'Entrega não encontrada.',
  internal_error: 'Algo deu errado. Tente novamente.',
};

export function errorMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : typeof e === 'string' ? e : (e as { message?: string })?.message ?? '';
  const code = (e as { code?: string })?.code;
  if (code && MESSAGES[code]) return MESSAGES[code];
  const key = Object.keys(MESSAGES).find((k) => raw.startsWith(k) || raw.includes(k));
  if (key) return MESSAGES[key];
  if (/Failed to fetch|NetworkError/i.test(raw)) return 'Sem conexão com a internet.';
  return raw || MESSAGES.internal_error;
}
