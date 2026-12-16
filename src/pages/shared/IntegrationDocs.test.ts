import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(path.resolve(__dirname, rel), 'utf8');
const app = read('../../App.tsx');
const layout = read('../../components/layout.tsx');
const page = read('./IntegrationDocs.tsx');
const merchant = read('../merchant/MerchantIntegration.tsx');

describe('página /docs privada', () => {
  it('/docs só para lojista e Admin logados; deslogado cai no login', () => {
    expect(app).toContain("<RequireRoles roles={['merchant', 'admin']} />");
    expect(app).toContain('<Route path="/docs" element={<IntegrationDocs />} />');
    // /docs não é rota pública nem dispensa backend/login.
    expect(app).not.toMatch(/PUBLIC_WITHOUT_BACKEND = \[[^\]]*'\/docs'/);
    // A guarda manda deslogado para /entrar e papel errado para a home dele.
    expect(layout).toContain('export function RequireRoles');
    expect(layout).toMatch(/if \(!session\) return <Navigate to="\/entrar" replace state=\{\{ from: loc\.pathname \}\} \/>/);
    expect(layout).toContain('if (!roles.includes(profile!.role))');
  });

  it('documentação legível, com chave de exemplo fictícia marcada', () => {
    expect(page).toContain('Integração com sistemas de pedidos');
    expect(page).toContain('go_live_EXEMPLO_FICTICIO_NAO_E_CHAVE_REAL');
    expect(page).toContain('chave fictícia');
    expect(page).toContain('Não existe chave pública');
    expect(page).toContain('external_order_id');
    expect(page).toContain('x-go-signature');
    // Nenhuma chave com cara de real na página (só a fictícia marcada).
    const chaves = page.match(/go_live_[A-Za-z0-9_-]+/g) ?? [];
    expect(chaves).toEqual(['go_live_EXEMPLO_FICTICIO_NAO_E_CHAVE_REAL']);
  });

  it('link a partir da tela de Integração do lojista', () => {
    expect(merchant).toContain('to="/docs"');
    expect(merchant).toContain('Documentação da integração');
  });
});
