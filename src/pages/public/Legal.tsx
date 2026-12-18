import { useLocation } from 'react-router-dom';
import { legalBackFromState } from '@/lib/legalBack';
import { AuthLayout } from './Auth';

/** Voltar inteligente: landing só para quem veio dela; app/direto → boas-vindas. */
function useLegalBack() {
  const location = useLocation();
  return legalBackFromState(location.state);
}

export const TERMS_VERSION = '2026-12-14';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-6">
      <h2 className="mb-2 text-lg font-bold">{title}</h2>
      <div className="space-y-2 text-sm leading-relaxed text-brand-black/80">{children}</div>
    </section>
  );
}

export function Terms() {
  const back = useLegalBack();
  return (
    <AuthLayout title="Termos de uso" subtitle={`Versão ${TERMS_VERSION}`} back={back}>
      <Section title="1. O serviço">
        <p>A GOLEVA é uma plataforma de intermediação que conecta estabelecimentos comerciais (lojistas) a entregadores autônomos (motoboys) para entregas sob demanda.</p>
      </Section>
      <Section title="2. Cadastro">
        <p>Os dados informados devem ser verdadeiros. Entregadores só recebem solicitações após a verificação de identidade e documentos. A conta é pessoal e intransferível.</p>
      </Section>
      <Section title="3. Preços e pagamentos">
        <p>O valor de cada entrega é calculado pela distância real da rota e exibido antes da confirmação. A busca por entregador começa somente após a confirmação do pagamento pelo provedor.</p>
        <p>O cadastro do entregador é gratuito; para receber chamados de corridas é necessária assinatura ativa (ou período gratuito vigente), paga via Pix ou cartão conforme o valor vigente exibido no app. Não há comissão por corrida: o entregador recebe o valor integral (100%) de cada entrega. O lojista não paga mensalidade e pode usar créditos do app, com taxa de serviço de recarga exibida antes do pagamento quando aplicável. Os repasses são feitos via Pix conforme as regras de liquidação.</p>
      </Section>
      <Section title="4. Cancelamentos">
        <p>O lojista pode cancelar antes da coleta; pagamentos já confirmados são estornados. Após a coleta, ocorrências seguem o fluxo de devolução ao estabelecimento.</p>
      </Section>
      <Section title="5. Responsabilidades">
        <p>O lojista é responsável pelo conteúdo e embalagem das encomendas, que devem ser lícitas. O entregador é responsável pela condução segura e pelo cumprimento das leis de trânsito.</p>
      </Section>
      <p className="text-xs text-brand-muted">Este texto é um modelo inicial e deve ser revisado por um advogado antes da operação comercial.</p>
    </AuthLayout>
  );
}

export function Privacy() {
  const back = useLegalBack();
  return (
    <AuthLayout title="Política de privacidade" subtitle={`Versão ${TERMS_VERSION}`} back={back}>
      <Section title="Dados que coletamos">
        <p>Cadastro (nome, CPF, contato), dados comerciais do lojista, documentos e dados da moto do entregador, chave Pix, endereços das entregas e localização do entregador enquanto está online ou em entrega.</p>
      </Section>
      <Section title="Como usamos">
        <p>Para operar as entregas, calcular preços, verificar identidade, processar pagamentos e cumprir obrigações legais (LGPD, Lei 13.709/2018).</p>
      </Section>
      <Section title="Localização">
        <p>A posição do entregador só é exibida ao lojista da entrega ativa e deixa de ser compartilhada ao final da entrega. Antes do aceite, lojistas veem apenas a quantidade de entregadores disponíveis, nunca posições individuais.</p>
      </Section>
      <Section title="Armazenamento e segurança">
        <p>Documentos ficam em armazenamento privado e são acessados por links temporários. O acesso aos dados é restrito por regras no banco de dados.</p>
      </Section>
      <Section title="Seus direitos">
        <p>Você pode acessar, corrigir e excluir sua conta pelo próprio app. Registros financeiros são mantidos pelo prazo legal, sem seus dados pessoais.</p>
      </Section>
      <p className="text-xs text-brand-muted">Modelo inicial: revise com um profissional jurídico e informe o contato do encarregado (DPO) antes de operar.</p>
    </AuthLayout>
  );
}
