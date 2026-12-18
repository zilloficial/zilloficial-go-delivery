import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatCnae, lookupCnpj, prettyCompanyName, segmentForCnae } from './cnpj';

// CNPJ fictício com dígitos verificadores válidos, só para teste.
const DOC = '11222333000181';

const payload = {
  razao_social: 'LANCHONETE SABOR DA CASA LTDA',
  nome_fantasia: 'SABOR DA CASA',
  descricao_situacao_cadastral: 'ATIVA',
  cnae_fiscal: 5611203,
  cnae_fiscal_descricao: 'Lanchonetes, casas de chá, de sucos e similares',
  cnaes_secundarios: [{ codigo: 5620104, descricao: 'Fornecimento de alimentos preparados para consumo domiciliar' }],
  ddd_telefone_1: '6635112020',
  cep: '78890000',
  descricao_tipo_de_logradouro: 'AVENIDA',
  logradouro: 'PORTO ALEGRE',
  numero: '1546',
  bairro: 'CENTRO',
  municipio: 'SORRISO',
  uf: 'MT',
  complemento: 'SALA B',
};

afterEach(() => vi.restoreAllMocks());

describe('lookupCnpj', () => {
  it('identifica a loja e monta endereço, segmento e CNAE', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => payload })));
    const r = await lookupCnpj(DOC);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.store.tradeName).toBe('Sabor da Casa');
    expect(r.store.legalName).toBe('Lanchonete Sabor da Casa LTDA');
    expect(r.store.status).toBe('ATIVA');
    expect(r.store.segment).toBe('Lanchonete');
    expect(r.store.courierCnae).toBe(false);
    expect(r.store.phone).toBe('6635112020');
    expect(r.store.address).toEqual({
      cep: '78890000', street: 'Avenida Porto Alegre', number: '1546',
      district: 'Centro', city: 'Sorriso', state: 'MT', complement: 'Sala B',
    });
  });

  it('detecta CNAE de entregador principal ou secundário', async () => {
    const courier = { ...payload, cnaes_secundarios: [{ codigo: 5320202, descricao: 'Serviços de entrega rápida' }] };
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => courier })));
    const r = await lookupCnpj(DOC);
    expect(r.ok && r.store.courierCnae).toBe(true);
  });

  it('CNPJ inválido nem consulta', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const r = await lookupCnpj('11222333000182');
    expect(r).toMatchObject({ ok: false, error: 'invalid' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('404 vira não encontrado e falha de rede não trava o manual', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
    expect(await lookupCnpj(DOC)).toMatchObject({ ok: false, error: 'not_found' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await lookupCnpj(DOC)).toMatchObject({ ok: false, error: 'network' });
  });
});

describe('segmentForCnae / prettyCompanyName / formatCnae', () => {
  it('mapeia só CNAE inequívoco', () => {
    expect(segmentForCnae('5611201')).toBe('Restaurante');
    expect(segmentForCnae('4711302')).toBe('Mercado');
    expect(segmentForCnae('4789004')).toBe('Pet shop');
    expect(segmentForCnae('9999999')).toBeNull();
  });
  it('arruma caixa alta da Receita sem mexer em nome já formatado', () => {
    expect(prettyCompanyName('MERCADO BOM PRECO ME')).toBe('Mercado Bom Preco ME');
    expect(prettyCompanyName('Mercado Bom Preço')).toBe('Mercado Bom Preço');
  });
  it('formata CNAE', () => {
    expect(formatCnae('5611203')).toBe('5611-2/03');
  });
});
