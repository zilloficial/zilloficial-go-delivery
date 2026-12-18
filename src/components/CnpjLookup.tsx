import { useState } from 'react';
import { Building2, Search } from 'lucide-react';
import { Alert, Button } from '@/components/ui';
import { COURIER_CNAE_MESSAGE, formatCnae, lookupCnpj, type CnpjStore } from '@/lib/cnpj';
import { isValidCNPJ, maskCEP, onlyDigits } from '@/lib/format';

/**
 * Botão "Buscar loja pelo CNPJ" + cartão "Loja encontrada".
 * Identifica a loja na Receita (BrasilAPI) e entrega os dados para a
 * tela preencher os campos (tudo continua editável).
 */
export function CnpjLookup({ cnpj, onFound }: {
  cnpj: string;
  onFound: (store: CnpjStore) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [found, setFound] = useState<CnpjStore | null>(null);
  const valid = isValidCNPJ(cnpj);
  // Se o CNPJ mudou depois da busca, o cartão antigo não vale mais.
  const store = found && found.cnpj === onlyDigits(cnpj) ? found : null;

  async function search() {
    setBusy(true); setError('');
    try {
      const r = await lookupCnpj(cnpj);
      if (!r.ok) { setFound(null); setError(r.message); return; }
      setFound(r.store);
      onFound(r.store);
    } finally {
      setBusy(false);
    }
  }

  const a = store?.address;
  const addressLine = a
    ? [[a.street, a.number].filter(Boolean).join(', '), a.complement, a.district,
       [a.city, a.state].filter(Boolean).join('/'), a.cep ? `CEP ${maskCEP(a.cep)}` : '']
      .filter(Boolean).join(' · ')
    : '';

  return (
    <div className="space-y-3">
      <Button type="button" variant="outline" block loading={busy} disabled={!valid || busy}
        onClick={() => void search()}>
        <Search className="h-4 w-4" /> Buscar loja pelo CNPJ
      </Button>
      {!valid && onlyDigits(cnpj).length > 0 && (
        <p className="text-xs text-brand-muted">Digite o CNPJ completo para buscar os dados da loja automaticamente.</p>
      )}
      {error && <Alert tone="red">{error}</Alert>}
      {store && (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
          <p className="flex items-center gap-2 font-bold">
            <Building2 className="h-4 w-4" /> Loja encontrada
            <span className={store.status === 'ATIVA'
              ? 'rounded-full bg-emerald-600 px-2 py-0.5 text-caption font-bold text-white'
              : 'rounded-full bg-red-600 px-2 py-0.5 text-caption font-bold text-white'}>
              {store.status || 'SEM SITUAÇÃO'}
            </span>
          </p>
          <p className="mt-2 font-semibold">{store.tradeName}</p>
          {store.legalName !== store.tradeName && <p className="text-emerald-900/80">{store.legalName}</p>}
          {store.primaryCnae && (
            <p className="mt-1 text-emerald-900/80">
              CNAE {formatCnae(store.primaryCnae.code)} — {store.primaryCnae.description}
            </p>
          )}
          {addressLine && <p className="mt-1 text-emerald-900/80">{addressLine}</p>}
          <p className="mt-2 text-xs text-emerald-900/70">
            Preenchemos os dados da loja e o endereço para você. Confira e ajuste o que precisar.
          </p>
        </div>
      )}
      {store && store.status && store.status !== 'ATIVA' && (
        <Alert tone="red">
          Atenção: este CNPJ está com situação <strong>{store.status}</strong> na Receita.
          Confira se é o CNPJ certo antes de continuar.
        </Alert>
      )}
      {store?.courierCnae && <Alert tone="red">{COURIER_CNAE_MESSAGE}</Alert>}
    </div>
  );
}
