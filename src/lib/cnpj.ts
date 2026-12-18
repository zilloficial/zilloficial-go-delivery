import { isValidCNPJ, onlyDigits } from './format';

/** Dados da loja identificados pelo CNPJ (Receita, via BrasilAPI). */
export interface CnpjStore {
  cnpj: string;
  legalName: string;
  tradeName: string;
  /** Situação cadastral, ex.: ATIVA, BAIXADA, INAPTA. */
  status: string;
  primaryCnae: { code: string; description: string } | null;
  secondaryCnaes: { code: string; description: string }[];
  /** CNAE principal ou secundário de entregador: não cadastra loja. */
  courierCnae: boolean;
  phone: string;
  address: {
    cep: string; street: string; number: string; district: string;
    city: string; state: string; complement: string;
  };
  /** Segmento sugerido a partir do CNAE principal, quando o mapa é seguro. */
  segment: string | null;
}

export type CnpjLookup =
  | { ok: true; store: CnpjStore }
  | { ok: false; error: 'invalid' | 'not_found' | 'network'; message: string };

// Mesma lista do servidor (server/src/cnae.ts): CNAE de entregador
// bloqueia cadastro de loja. Aqui é só aviso imediato na tela; quem
// bloqueia de verdade continua sendo o servidor.
const COURIER_CNAES = new Set([
  '5320201', '5320202',
  '4930201', '4930202', '4930203', '4930204',
  '5229099',
]);

export const COURIER_CNAE_MESSAGE =
  'Este CNPJ é de atividade de entregas e não pode cadastrar loja. Para trabalhar com entregas, cadastre-se como entregador.';

// CNAE principal (prefixo) -> segmento da lista do cadastro. Só entra
// mapeamento inequívoco; o resto fica para a pessoa escolher.
const SEGMENT_BY_CNAE: [string, string][] = [
  ['5611201', 'Restaurante'], // restaurantes e similares
  ['5611203', 'Lanchonete'], // lanchonetes, casas de chá, de sucos e similares
  ['5611204', 'Restaurante'], // bares e outros estabelecimentos especializados em servir bebidas
  ['5620101', 'Restaurante'], // fornecimento de alimentos preparados preponderantemente para empresas
  ['5620104', 'Restaurante'], // fornecimento de alimentos preparados preponderantemente para consumo domiciliar
  ['4711301', 'Mercado'], // hipermercados
  ['4711302', 'Mercado'], // supermercados
  ['4712100', 'Mercado'], // minimercados, mercearias e armazéns
  ['4771701', 'Farmácia'], // comércio varejista de produtos farmacêuticos, com manipulação
  ['4771702', 'Farmácia'], // comércio varejista de produtos farmacêuticos, sem manipulação
  ['4771703', 'Farmácia'], // comércio varejista de produtos farmacêuticos homeopáticos
  ['4781400', 'Loja de roupas'], // comércio varejista de artigos do vestuário e acessórios
  ['4752100', 'Eletrônicos'], // comércio varejista especializado de equipamentos de telefonia e comunicação
  ['4751201', 'Eletrônicos'], // comércio varejista especializado de equipamentos e suprimentos de informática
  ['4789004', 'Pet shop'], // comércio varejista de animais vivos e de artigos e alimentos para animais de estimação
  ['4789002', 'Floricultura'], // comércio varejista de plantas e flores naturais
  ['18130', 'Gráfica'], // impressão de materiais para outros usos / gráfica
  ['18121', 'Gráfica'], // impressão de jornais, livros, revistas e outras publicações periódicas
];

export function segmentForCnae(code: string): string | null {
  const hit = SEGMENT_BY_CNAE.find(([prefix]) => code.startsWith(prefix));
  return hit ? hit[1] : null;
}

const KEEP_UPPER = new Set(['LTDA', 'ME', 'EPP', 'EIRELI', 'SA', 'S/A', 'MEI', 'SS', 'CIA']);

/** "LANCHONETE DO ZE LTDA" -> "Lanchonete do Ze LTDA" (editável depois). */
export function prettyCompanyName(v: string): string {
  const clean = v.trim().replace(/\s+/g, ' ');
  if (!clean || clean !== clean.toUpperCase()) return clean;
  return clean.split(' ').map((w, i) => {
    if (KEEP_UPPER.has(w)) return w;
    const lower = w.toLowerCase();
    if (i > 0 && ['de', 'da', 'do', 'das', 'dos', 'e'].includes(lower)) return lower;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }).join(' ');
}

const str = (v: unknown) => String(v ?? '').trim();

/** Consulta o CNPJ na BrasilAPI (dados públicos da Receita). */
export async function lookupCnpj(cnpj: string): Promise<CnpjLookup> {
  const doc = onlyDigits(cnpj);
  if (!isValidCNPJ(doc)) {
    return { ok: false, error: 'invalid', message: 'Digite um CNPJ válido para buscar a loja.' };
  }
  let res: Response;
  try {
    res = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${doc}`, {
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return {
      ok: false, error: 'network',
      message: 'Não consegui consultar o CNPJ agora. Confira a internet ou preencha os dados manualmente.',
    };
  }
  if (res.status === 404) {
    return {
      ok: false, error: 'not_found',
      message: 'CNPJ não encontrado na Receita. Confira os números ou preencha os dados manualmente.',
    };
  }
  if (!res.ok) {
    return {
      ok: false, error: 'network',
      message: 'A consulta do CNPJ falhou agora. Tente de novo ou preencha os dados manualmente.',
    };
  }
  const d = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!d || !str(d.razao_social)) {
    return {
      ok: false, error: 'not_found',
      message: 'CNPJ não encontrado na Receita. Confira os números ou preencha os dados manualmente.',
    };
  }
  const primaryCode = onlyDigits(str(d.cnae_fiscal));
  const primary = primaryCode
    ? { code: primaryCode, description: str(d.cnae_fiscal_descricao) }
    : null;
  const secondary = (Array.isArray(d.cnaes_secundarios) ? d.cnaes_secundarios : [])
    .map((s) => {
      const row = s as Record<string, unknown>;
      return { code: onlyDigits(str(row.codigo)), description: str(row.descricao) };
    })
    .filter((s) => s.code);
  const legalName = prettyCompanyName(str(d.razao_social));
  const tradeName = prettyCompanyName(str(d.nome_fantasia)) || legalName;
  const streetType = str(d.descricao_tipo_de_logradouro);
  const streetName = str(d.logradouro);
  const street = prettyCompanyName(
    streetType && !streetName.toUpperCase().startsWith(streetType.toUpperCase())
      ? `${streetType} ${streetName}` : streetName,
  );
  return {
    ok: true,
    store: {
      cnpj: doc,
      legalName,
      tradeName,
      status: str(d.descricao_situacao_cadastral).toUpperCase(),
      primaryCnae: primary,
      secondaryCnaes: secondary,
      courierCnae: (primary !== null && COURIER_CNAES.has(primary.code))
        || secondary.some((s) => COURIER_CNAES.has(s.code)),
      phone: onlyDigits(str(d.ddd_telefone_1)),
      address: {
        cep: onlyDigits(str(d.cep)),
        street,
        number: str(d.numero),
        district: prettyCompanyName(str(d.bairro)),
        city: prettyCompanyName(str(d.municipio)),
        state: str(d.uf).toUpperCase(),
        complement: prettyCompanyName(str(d.complemento)),
      },
      segment: primary ? segmentForCnae(primary.code) : null,
    },
  };
}

export function formatCnae(code: string): string {
  const d = onlyDigits(code);
  return d.length === 7 ? `${d.slice(0, 4)}-${d[4]}/${d.slice(5)}` : code;
}
