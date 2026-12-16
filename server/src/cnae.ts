// CNAE de entregador não cadastra loja (regra do Zill, 2026-12-16):
// "CNAE de entregador nao entra de forma nenhuma, bloqueie na hora para
// loja, só é válido para entregas".
//
// Decisão principal × secundário (Zill, 2026-12-16 16:07): bloqueia se
// QUALQUER CNAE do CNPJ — principal OU secundário — for de
// entrega/transporte de encomendas. Sem exceção pra comércio com entrega
// própria: CNAE de entregador só vale pra entregas.
//
// Consulta pública do CNPJ na BrasilAPI (dados da Receita), com timeout e
// cache em memória. Se a consulta falhar, NÃO trava cadastro legítimo:
// status 'unknown' e o Admin confere na aprovação. Se voltar qualquer CNAE
// de entregador, bloqueia na hora.

// Atividades de entrega/transporte de encomendas (código só com dígitos):
// 5320-2/01 serviços de malote, exceto Correios
// 5320-2/02 serviços de entrega rápida (o CNAE do motoboy/entregador)
// 4930-2/01 transporte rodoviário de carga municipal
// 4930-2/02 transporte rodoviário de carga intermunicipal/interestadual
// 4930-2/03 transporte rodoviário de produtos perigosos
// 4930-2/04 transporte rodoviário de mudanças
// 5229-0/99 outras atividades auxiliares dos transportes terrestres
//           (aceito nos programas de entregador; genérico, mas é transporte)
export const COURIER_CNAES = new Set([
  '5320201', '5320202',
  '4930201', '4930202', '4930203', '4930204',
  '5229099',
]);

export const CNAE_BLOCK_MESSAGE =
  'Este CNPJ é de atividade de entregas e não pode cadastrar loja. Para trabalhar com entregas, cadastre-se como entregador.';

export interface CnaeInfo { code: string; description: string }
export interface CnaeCheck {
  status: 'ok' | 'flagged' | 'unknown';
  primary: CnaeInfo | null;
  secondary: CnaeInfo[];
  blocked: boolean;
}

const digitsOnly = (v: unknown) => String(v ?? '').replace(/\D/g, '');

export function evaluateCnae(primary: CnaeInfo | null, secondary: CnaeInfo[]): CnaeCheck {
  const blocked = (primary !== null && COURIER_CNAES.has(primary.code))
    || secondary.some((s) => COURIER_CNAES.has(s.code));
  if (!primary && !blocked) return { status: 'unknown', primary: null, secondary, blocked: false };
  return { status: blocked ? 'flagged' : 'ok', primary, secondary, blocked };
}

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean; json: () => Promise<unknown>;
}>;

const cache = new Map<string, { at: number; check: CnaeCheck }>();
const CACHE_MS = 24 * 60 * 60 * 1000;

export async function checkCnpjCnae(
  cnpj: string,
  fetchImpl: FetchLike = fetch as FetchLike,
  now: () => number = Date.now,
): Promise<CnaeCheck> {
  const doc = digitsOnly(cnpj);
  const hit = cache.get(doc);
  if (hit && now() - hit.at < CACHE_MS) return hit.check;
  let check: CnaeCheck = { status: 'unknown', primary: null, secondary: [], blocked: false };
  try {
    const res = await fetchImpl(`https://brasilapi.com.br/api/cnpj/v1/${doc}`, {
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const data = (await res.json()) as Record<string, unknown>;
      const primaryCode = digitsOnly(data.cnae_fiscal);
      const primary = primaryCode
        ? { code: primaryCode, description: String(data.cnae_fiscal_descricao ?? '') }
        : null;
      const secondary = (Array.isArray(data.cnaes_secundarios) ? data.cnaes_secundarios : [])
        .map((s) => {
          const row = s as Record<string, unknown>;
          return { code: digitsOnly(row.codigo), description: String(row.descricao ?? '') };
        })
        .filter((s) => s.code);
      check = evaluateCnae(primary, secondary);
    }
  } catch {
    // Consulta fora do ar: não trava cadastro legítimo; Admin confere.
  }
  // Só cacheia resposta de verdade; 'unknown' tenta de novo na próxima.
  if (check.status !== 'unknown') cache.set(doc, { at: now(), check });
  return check;
}
