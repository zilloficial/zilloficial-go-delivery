import { useFeatureReleased } from '@/hooks/useAppVersion';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  ArrowRight, BadgeCheck, Bike, ChevronDown, Clock, CreditCard, Mail, MapPinned, Radar, Route, ShieldCheck, Smartphone, Store, Wallet, Zap,
} from 'lucide-react';
import { Logo, Mascot } from '@/components/brand';
import printLojista from '@/assets/print-lojista-resumo.svg';
import printMotoboy from '@/assets/print-motoboy-chamada.svg';
import { Button } from '@/components/ui';
import { apiGet, isConfigured } from '@/lib/api';
import { brl } from '@/lib/format';
import {
  fareForDistance, kmLabel, normalizePricing, type DistancePricing, type RawPricing,
} from '@/lib/pricing';
import {
  pctFromBps, ridesForBalance, type MonetizationPublic, type RechargePackage,
} from '@/lib/monetization';

/**
 * Pacotes de recarga da spec do dono (taxa embutida: paga X, entra o saldo).
 * Só é o padrão até /monetization/public responder — a tabela exibida é a
 * vigente na API (pacotes, taxas e selos configuráveis pelo admin).
 */
const FALLBACK_PACKAGES: RechargePackage[] = [
  { id: 'fb-50', name: 'Essencial', amount_cents: 5000, credits_cents: 4500, fee_bps: 1000, fee_cents: 500, total_cents: 5000, badge: null, sort: 1 },
  { id: 'fb-100', name: 'Básico', amount_cents: 10000, credits_cents: 9100, fee_bps: 900, fee_cents: 900, total_cents: 10000, badge: null, sort: 2 },
  { id: 'fb-250', name: 'Plus', amount_cents: 25000, credits_cents: 23000, fee_bps: 800, fee_cents: 2000, total_cents: 25000, badge: null, sort: 3 },
  { id: 'fb-500', name: 'Pro', amount_cents: 50000, credits_cents: 46500, fee_bps: 700, fee_cents: 3500, total_cents: 50000, badge: 'RECOMENDADO', sort: 4 },
  { id: 'fb-1000', name: 'Business', amount_cents: 100000, credits_cents: 94000, fee_bps: 600, fee_cents: 6000, total_cents: 100000, badge: null, sort: 5 },
  { id: 'fb-2000', name: 'Premium', amount_cents: 200000, credits_cents: 190000, fee_bps: 500, fee_cents: 10000, total_cents: 200000, badge: 'MELHOR CUSTO-BENEFÍCIO', sort: 6 },
];

const fade = { initial: { opacity: 0, y: 24 }, whileInView: { opacity: 1, y: 0 }, viewport: { once: true, margin: '-60px' }, transition: { duration: 0.5 } };

function Feature({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <motion.div {...fade} className="card h-full p-6">
      <div className="grid h-12 w-12 place-items-center rounded-2xl bg-brand-orangeSoft text-brand-orange">{icon}</div>
      <h3 className="mt-4 text-lg font-bold">{title}</h3>
      <p className="mt-1.5 text-sm leading-relaxed text-brand-muted">{text}</p>
    </motion.div>
  );
}

function StepItem({ n, title, text }: { n: number; title: string; text: string }) {
  return (
    <motion.div {...fade} className="flex gap-4 rounded-3xl border border-white/10 bg-white/[0.04] p-5">
      <div className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-go-gradient font-display font-bold text-white">{n}</div>
      <div>
        <h4 className="font-bold">{title}</h4>
        <p className="mt-1 text-sm text-white/65">{text}</p>
      </div>
    </motion.div>
  );
}

export default function Landing() {
  const ready = useFeatureReleased('1.2.0');
  // Tabela de distância: valores da API /pricing; até ela responder (ou se
  // cair), valem os padrões da spec do dono (R$ 8 até 2 km, +R$ 1/km
  // iniciado até 14 km, +R$ 1,50/km acima, teto de R$ 15 por entrega).
  const [tariff, setTariff] = useState<DistancePricing>(() => normalizePricing(null));
  // Mensalidade e dias grátis do entregador vêm de /monetization/public
  // (configuráveis pelo admin: período grátis de 1 dia até quantos ele
  // decidir). Antes da resposta, não promete dias grátis.
  const [courierSub, setCourierSub] = useState({ cents: 9990, trial_enabled: false, trial_days: 0, recharge_fee: true });
  const [packages, setPackages] = useState<RechargePackage[]>(FALLBACK_PACKAGES);
  const [customMin, setCustomMin] = useState(2000);
  useEffect(() => {
    if (!isConfigured) return;
    apiGet<{ pricing: RawPricing }>('/pricing', { auth: false })
      .then((data) => { if (data.pricing) setTariff(normalizePricing(data.pricing)); })
      .catch(() => undefined);
    apiGet<MonetizationPublic>('/monetization/public', { auth: false })
      .then((data) => {
        if (data.subscription) {
          setCourierSub({
            cents: data.subscription.price_cents,
            trial_enabled: data.subscription.trial_enabled,
            trial_days: data.subscription.trial_days,
            recharge_fee: !!data.recharge?.fee_enabled,
          });
        }
        if (data.recharge?.packages?.length) {
          setPackages([...data.recharge.packages].sort((a, b) => a.sort - b.sort));
        }
        if (data.recharge?.custom_min_cents) setCustomMin(data.recharge.custom_min_cents);
      })
      .catch(() => undefined);
  }, []);
  const monthly = brl(courierSub.cents);
  const trialText = courierSub.trial_enabled && courierSub.trial_days > 0
    ? ` Experimente ${courierSub.trial_days} dias grátis!` : '';
  const faqs: [string, string][] = [
    ['Quanto custa chamar um motoboy?', `O valor é calculado pela rota real das ruas: ${brl(tariff.base_fare_cents)} até ${kmLabel(tariff.included_distance_m / 1000)} km, +${brl(tariff.tier1_per_km_cents)} por km iniciado até ${kmLabel(tariff.tier1_km)} km e +${brl(tariff.tier2_per_km_cents)} por km iniciado acima disso. Você vê o preço exato antes de confirmar a chamada, sem mensalidade para o lojista.`],
    ['Como pago a entrega?', `Com créditos do app: o saldo fica na sua loja e cada corrida debita o valor da rota. Você recarrega os créditos com Pix ou cartão.${courierSub.recharge_fee ? ' Na recarga de créditos a taxa de serviço já está inclusa no valor pago, exibida antes do pagamento — quanto maior a recarga, menor a taxa.' : ''}`],
    ['Como funciona a recarga de créditos?', (() => {
      const p = packages.find((x) => /recomendado|popular/i.test(x.badge ?? '')) ?? packages[0];
      return p
        ? `Você escolhe um pacote ou um valor personalizado (a partir de ${brl(customMin)}). A taxa já está embutida: por exemplo, pagando ${brl(p.amount_cents)}${courierSub.recharge_fee && p.fee_cents > 0 ? ` (taxa inclusa de ${pctFromBps(p.fee_bps)})` : ''}, entram ${brl(p.credits_cents)} de saldo na carteira — até ${ridesForBalance(p.credits_cents, tariff.base_fare_cents)} corridas na tarifa mínima. Nada é cobrado além do valor do pacote, e o saldo que sobra fica para as próximas entregas.`
        : 'Você recarrega créditos e cada corrida debita o valor da rota, com a taxa já inclusa no valor pago.';
    })()],
    ['O lojista paga mensalidade?', 'Não. A loja não tem mensalidade nem fidelidade: paga só pelas entregas, com créditos do app recarregados na carteira via Pix ou cartão.'],
    ['Sou entregador. Como funciona a assinatura?', `O cadastro é gratuito. Para receber chamados, a assinatura é de ${monthly} por mês, com entregas ilimitadas e 100% do frete para você, sem comissão por corrida.${courierSub.trial_enabled && courierSub.trial_days > 0 ? ` Após a aprovação, você começa com ${courierSub.trial_days} ${courierSub.trial_days === 1 ? 'dia' : 'dias'} grátis.` : ''}`],
    ['Posso mandar várias entregas na mesma rota?', 'Sim. Monte a rota com paradas 01, 02, 03 na ordem que o motoboy deve seguir, desenhando no mapa ou pelos endereços. O preço considera o trajeto completo.'],
    ['Como sei onde está meu pedido?', 'Você acompanha o entregador ao vivo no mapa, com a foto dele e o status de cada parada até a entrega ser finalizada.'],
    ['Sou entregador. Quanto eu ganho por entrega?', `100% do frete é seu: você recebe o valor integral de cada entrega, sem comissão por corrida. O cadastro é gratuito; para receber chamados, a assinatura é de apenas ${monthly} por mês.${courierSub.trial_enabled && courierSub.trial_days > 0 ? ` Experimente ${courierSub.trial_days} dias grátis!` : ''}`],
    ['Sou entregador. Quando recebo?', 'Assim que você finaliza a entrega, o ganho fica disponível no seu saldo, com extrato detalhado. Antes de aceitar, você vê valor, destino e paradas.'],
    ['Preciso instalar algum aplicativo?', 'Não precisa baixar de loja de aplicativos: a GOLEVA roda no navegador e pode ser instalada na tela inicial do celular, com notificações de chamados.'],
  ];

  return (
    <div id="top" className="min-h-dvh bg-white">
      {/* NAV */}
      <header className="fixed inset-x-0 top-[var(--go-top-banner,0px)] z-30 px-3 sm:px-0">
        <div className="mx-auto mt-[calc(env(safe-area-inset-top,0px)+0.75rem)] flex max-w-6xl xl:max-w-7xl items-center justify-between rounded-2xl bg-brand-black/70 px-4 py-2.5 backdrop-blur-xl md:mt-4 md:px-6">
          <Logo dark size={30} />
          <nav aria-label="Seções da página" className="hidden items-center gap-7 text-sm font-medium text-white/75 md:flex">
            <a href="#como-funciona" className="hover:text-white">Como funciona</a>
            <a href="#lojistas" className="hover:text-white">Para lojistas</a>
            <a href="#entregadores" className="hover:text-white">Para entregadores</a>
            <a href="#precos" className="hover:text-white">Preços</a>
            <a href="#creditos" className="hover:text-white">Créditos</a>
            <a href="#faq" className="hover:text-white">Dúvidas</a>
          </nav>
          <div className="flex items-center gap-2">
            <Link to={ready ? '/app' : '/entrar'} className="hidden rounded-xl px-3 py-2 text-sm font-semibold text-white hover:bg-white/10 sm:block">Entrar</Link>
            <Link to={ready ? '/app' : '/boas-vindas'}><Button size="sm">Começar</Button></Link>
          </div>
        </div>
      </header>

      <main>
      {/* HERO */}
      <section className="relative overflow-hidden bg-brand-black pb-20 pt-[calc(7rem+env(safe-area-inset-top,0px))] text-white md:pb-28 md:pt-[calc(9rem+env(safe-area-inset-top,0px))]">
        <div className="pointer-events-none absolute -left-40 -top-40 h-[520px] w-[520px] rounded-full bg-brand-orange/25 blur-[120px]" />
        <div className="pointer-events-none absolute -bottom-40 right-0 h-[460px] w-[460px] rounded-full bg-brand-yellow/15 blur-[120px]" />
        <div className="relative mx-auto grid max-w-6xl xl:max-w-7xl items-center gap-10 px-5 md:grid-cols-2">
          <motion.div initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }}>
            <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-brand-yellow">
              <Zap className="h-3.5 w-3.5" /> Entregas sob demanda para o seu negócio
            </span>
            <h1 className="mt-5 text-[44px] font-extrabold leading-[1.02] md:text-6xl">
              Você vende.<br /><span className="text-gradient">A gente entrega.</span>
            </h1>
            <p className="mt-5 max-w-md text-lg text-white/70">
              A GOLEVA conecta seu estabelecimento a motoboys disponíveis na região em segundos. Lojista sem mensalidade, sem complicação: chamou, chegou.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Link to="/cadastro/lojista"><Button size="lg" block className="sm:w-auto"><Store className="h-5 w-5" />Sou lojista</Button></Link>
              <Link to="/cadastro/entregador"><Button size="lg" variant="outlineDark" block className="sm:w-auto"><Bike className="h-5 w-5" />Sou entregador</Button></Link>
            </div>
            <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm text-white/60">
              <span className="flex items-center gap-1.5"><Route className="h-4 w-4 text-brand-yellow" />Preço pela rota real</span>
              <span className="flex items-center gap-1.5"><Wallet className="h-4 w-4 text-brand-yellow" />Lojista sem mensalidade</span>
              <span className="flex items-center gap-1.5"><Bike className="h-4 w-4 text-brand-yellow" />Entregador fica com 100% do frete</span>
              <span className="flex items-center gap-1.5"><MapPinned className="h-4 w-4 text-brand-yellow" />Rastreio ao vivo</span>
            </div>
          </motion.div>
          <div className="relative mx-auto w-full max-w-md">
            <div className="absolute inset-8 rounded-full bg-go-gradient opacity-30 blur-3xl" />
            {/* chão: o mascote fica de pé sobre uma base, sem flutuar */}
            <div className="relative mx-auto w-fit pb-6">
              <div className="absolute bottom-3 left-1/2 h-14 w-[86%] -translate-x-1/2 rounded-[50%] bg-[radial-gradient(ellipse_at_center,rgba(255,138,0,0.28),rgba(255,96,0,0.08)_55%,transparent_75%)] ring-1 ring-brand-orange/25" />
              <div className="absolute bottom-[18px] left-1/2 h-6 w-[50%] -translate-x-1/2 rounded-[50%] bg-black/80 blur-md" />
              <div className="absolute bottom-[22px] left-1/2 h-px w-[90%] -translate-x-1/2 bg-gradient-to-r from-transparent via-brand-orange/70 to-transparent" />
              <Mascot art="scooter" ground={false} eager className="relative mx-auto h-[400px] md:h-[500px]" />
            </div>
            <motion.div initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.5 }}
              className="glass absolute left-0 top-16 hidden rounded-2xl md:block px-4 py-3 text-brand-black shadow-soft">
              <p className="text-xs text-brand-muted">Entregador encontrado</p>
              <p className="flex items-center gap-1.5 text-sm font-bold"><BadgeCheck className="h-4 w-4 text-emerald-700" />A caminho da coleta</p>
            </motion.div>
          </div>
        </div>
      </section>

      {/* CATEGORIAS */}
      <section className="mx-auto max-w-6xl xl:max-w-7xl px-5 pt-14 md:pt-20">
        <div className="grid grid-cols-3 items-end gap-3 text-center sm:gap-6">
          {([
            ['pizza', 'Restaurantes e lanchonetes'],
            ['mercado', 'Mercados e lojas'],
            ['encomenda', 'Encomendas e documentos'],
          ] as const).map(([art, label]) => (
            <motion.div key={art} {...fade} className="flex flex-col items-center">
              <Mascot art={art} className="h-32 sm:h-44 md:h-56" />
              <p className="mt-3 text-sm font-bold sm:text-base">{label}</p>
            </motion.div>
          ))}
        </div>
        <p className="mx-auto mt-6 max-w-xl text-center text-sm text-brand-muted">Qualquer estabelecimento pode chamar: a GOLEVA busca o motoboy e você acompanha tudo pelo mapa.</p>
      </section>

      {/* COMO FUNCIONA */}
      <section id="como-funciona" className="scroll-mt-24 mx-auto max-w-6xl xl:max-w-7xl px-5 py-20 md:py-28">
        <div className="flex items-end justify-between gap-6">
          <motion.div {...fade} className="max-w-2xl">
            <p className="text-sm font-bold uppercase tracking-wider text-brand-orange">Como funciona</p>
            <h2 className="mt-2 text-3xl font-extrabold md:text-4xl">Do pedido à porta do cliente em poucos toques</h2>
          </motion.div>
          <motion.div {...fade} className="hidden shrink-0 sm:block"><Mascot art="rastreamento" className="h-40 md:h-48" /></motion.div>
        </div>
        <div className="mt-12 grid gap-5 md:grid-cols-3">
          <Feature icon={<Smartphone className="h-6 w-6" />} title="Chame um motoboy" text="Informe o destino e veja na hora o valor calculado pela rota real das ruas, sem surpresas." />
          <Feature icon={<Radar className="h-6 w-6" />} title="Busca automática" text="Encontramos os entregadores mais próximos e ampliamos o raio aos poucos até alguém aceitar." />
          <Feature icon={<MapPinned className="h-6 w-6" />} title="Acompanhe ao vivo" text="Veja o entregador no mapa, cada etapa com horário e confirmação de cada parada pelo entregador." />
        </div>
      </section>

      {/* LOJISTAS */}
      <section id="lojistas" className="scroll-mt-24 bg-brand-bg py-20 md:py-28">
        <div className="mx-auto grid max-w-6xl xl:max-w-7xl items-center gap-12 px-5 md:grid-cols-2">
          <motion.div {...fade}>
            <p className="text-sm font-bold uppercase tracking-wider text-brand-orange">Para lojistas</p>
            <h2 className="mt-2 text-3xl font-extrabold md:text-4xl">Sua loja com entrega própria, sem frota própria</h2>
            <p className="mt-4 text-brand-muted">Restaurantes, farmácias, lojas, escritórios: qualquer estabelecimento pode chamar um motoboy quando precisar e pagar só pelo que usar.</p>
            <ul className="mt-6 space-y-3 text-sm">
              {['Endereço da loja salvo como ponto de coleta', 'Várias entregas acontecendo ao mesmo tempo', courierSub.recharge_fee
                ? 'Corrida paga com créditos do app — recarga via Pix ou cartão, com taxa de serviço já inclusa no valor, menor quanto maior a recarga'
                : 'Corrida paga com créditos do app, recarregados via Pix ou cartão', 'Relatórios em PDF e CSV de tudo que foi gasto'].map((t) => (
                <li key={t} className="flex items-center gap-2.5"><BadgeCheck className="h-5 w-5 text-brand-orange" />{t}</li>
              ))}
            </ul>
            <Link to="/cadastro/lojista"><Button size="lg" className="mt-8">Cadastrar minha loja <ArrowRight className="h-5 w-5" /></Button></Link>
          </motion.div>
          <motion.figure {...fade} className="mx-auto w-full max-w-md lg:max-w-lg">
            <img
              src={printLojista}
              alt="Tela real do lojista na GOLEVA: resumo da chamada com a rota no mapa, valor de R$ 8,00 e pagamento com créditos do app (dados de exemplo)"
              width={754}
              height={740}
              loading="lazy"
              decoding="async"
              className="h-auto w-full rounded-3xl border border-black/10 bg-white shadow-soft"
            />
            <figcaption className="mt-3 text-center text-sm text-brand-muted">
              Tela real do lojista: você vê a rota e o preço antes de confirmar. Dados de exemplo.
            </figcaption>
          </motion.figure>
        </div>
      </section>

      {/* ENTREGADORES */}
      <section id="entregadores" className="scroll-mt-24 overflow-x-clip bg-brand-black py-16 text-white sm:py-20 lg:py-24">
        <div className="mx-auto grid max-w-6xl items-start gap-10 px-5 sm:px-6 lg:grid-cols-2 lg:gap-12 xl:max-w-7xl xl:gap-16">
          <motion.div {...fade} className="min-w-0 lg:sticky lg:top-28">
            <p className="text-sm font-bold uppercase tracking-wider text-brand-yellow">Para entregadores</p>
            <h2 className="mt-2 text-[2rem] font-extrabold leading-tight sm:text-4xl">Você entrega. Você ganha. 100% é seu!</h2>
            <p className="mt-4 text-base leading-relaxed text-white/80 sm:text-lg">
              No GOLEVA, você recebe o valor integral de cada entrega. O cadastro é gratuito;
              para receber chamados de corridas, a assinatura é de apenas {monthly} por mês — faça
              quantas entregas quiser, sem pagar comissão por corrida.{trialText}
            </p>
            <p className="mt-3 text-white/65">Você vê quanto vai receber antes de aceitar. O ganho fica disponível no seu saldo assim que você finaliza a entrega.</p>

            {/* Plano do entregador: mensalidade e dias grátis vêm da API */}
            <motion.div {...fade} className="mt-7 rounded-4xl border border-white/10 bg-white/[0.04] p-5 sm:mt-8 sm:p-6">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-brand-yellow">Assinatura do entregador</p>
                  <p className="mt-1 font-display text-4xl font-extrabold">
                    {monthly}<span className="text-base font-bold text-white/55">/mês</span>
                  </p>
                </div>
                {courierSub.trial_enabled && courierSub.trial_days > 0 && (
                  <span className="rounded-full bg-go-gradient px-3 py-1.5 text-sm font-extrabold text-white">
                    {courierSub.trial_days} {courierSub.trial_days === 1 ? 'dia' : 'dias'} grátis para começar
                  </span>
                )}
              </div>
              <ul className="mt-4 space-y-2 text-sm text-white/80">
                {[
                  'Cadastro gratuito — você só assina para receber chamados',
                  '100% do frete é seu, sem comissão por corrida',
                  'Entregas ilimitadas durante a assinatura',
                  ...(courierSub.trial_enabled && courierSub.trial_days > 0
                    ? [`Período grátis de ${courierSub.trial_days} ${courierSub.trial_days === 1 ? 'dia' : 'dias'} após a aprovação`]
                    : []),
                ].map((t) => (
                  <li key={t} className="flex items-center gap-2.5">
                    <BadgeCheck className="h-5 w-5 shrink-0 text-brand-yellow" />{t}
                  </li>
                ))}
              </ul>
              {/* Exemplo ilustrativo (sem dados reais): frete integral */}
              <div className="mt-4 rounded-2xl bg-brand-black/60 p-4 text-sm">
                <p className="text-xs font-semibold uppercase tracking-wide text-white/45">Exemplo ilustrativo</p>
                <div className="mt-2 flex items-center justify-between gap-3">
                  <span className="min-w-0 text-white/70">Corrida de 5 km (lojista paga)</span>
                  <b className="shrink-0 whitespace-nowrap">{brl(fareForDistance(5000, tariff))}</b>
                </div>
                <div className="mt-1 flex items-center justify-between gap-3">
                  <span className="min-w-0 text-white/70">Você recebe (100% do frete)</span>
                  <b className="shrink-0 whitespace-nowrap text-emerald-400">{brl(fareForDistance(5000, tariff))}</b>
                </div>
                <div className="mt-1 flex items-center justify-between gap-3">
                  <span className="min-w-0 text-white/70">Comissão da GOLEVA por corrida</span>
                  <b className="shrink-0 whitespace-nowrap">R$ 0,00</b>
                </div>
              </div>
            </motion.div>

            <Link to="/cadastro/entregador" className="mt-7 block sm:mt-8 sm:inline-block"><Button size="lg" className="w-full justify-center sm:w-auto">Quero entregar <ArrowRight className="h-5 w-5" /></Button></Link>
          </motion.div>
          <div className="flex min-w-0 flex-col gap-4">
            <StepItem n={1} title="Cadastre-se e envie seus documentos" text="CNH, documento da moto e uma selfie. Seus dados ficam em ambiente privado." />
            <StepItem n={2} title="Aguarde a verificação" text="Cadastro gratuito. Após a aprovação, com a assinatura ativa (ou no período grátis), você já pode ficar online e receber chamados." />
            <StepItem n={3} title="Aceite entregas perto de você" text="Valor integral do frete, distância e rota aparecem antes do aceite — sem comissão por corrida." />
            <StepItem n={4} title="Ganho no saldo na hora" text="Finalizou, o valor já aparece no seu saldo, com extrato detalhado de cada entrega." />
            <motion.figure {...fade} className="relative mt-4">
              <div aria-hidden className="pointer-events-none absolute bottom-10 left-1/2 h-56 w-56 -translate-x-1/2 rounded-full bg-brand-orange/25 blur-3xl" />
              <div className="relative flex items-end justify-center gap-3 sm:gap-6">
                <img
                  src={printMotoboy}
                  alt="Tela real do motoboy na GOLEVA: nova entrega de R$ 11,00 em 5,0 km, com loja, destino e botões Recusar e Aceitar (dados de exemplo)"
                  width={344}
                  height={706}
                  loading="lazy"
                  decoding="async"
                  className="h-auto w-36 shrink-0 rounded-3xl border border-white/15 bg-white shadow-soft min-[400px]:w-44 sm:w-52 lg:w-56 xl:w-64"
                />
                <Mascot art="corrida" className="w-24 shrink-0 min-[400px]:w-28 sm:w-36 lg:w-40 xl:w-48" />
              </div>
              <figcaption className="relative mt-3 text-center text-sm text-white/60">
                Tela real do motoboy: valor e destino antes de aceitar. Dados de exemplo.
              </figcaption>
            </motion.figure>
          </div>
        </div>
      </section>

      {/* PREÇOS */}
      <section id="precos" className="scroll-mt-24 mx-auto max-w-6xl xl:max-w-7xl px-5 py-20 md:py-28">
        <div className="flex items-end justify-center gap-6">
          <motion.div {...fade} className="hidden shrink-0 sm:block"><Mascot art="cupom" className="h-40 md:h-48" /></motion.div>
          <motion.div {...fade} className="max-w-2xl text-center sm:text-left">
            <p className="text-sm font-bold uppercase tracking-wider text-brand-orange">Preço justo e transparente</p>
            <h2 className="mt-2 text-3xl font-extrabold md:text-4xl">Você paga pela distância real percorrida</h2>
            <p className="mt-3 text-brand-muted">O valor é calculado no servidor pela rota nas ruas, nunca em linha reta. O pagamento da corrida é com créditos do app, recarregados via Pix ou cartão.</p>
          </motion.div>
        </div>
        <div className="mx-auto mt-12 grid max-w-4xl gap-5 sm:grid-cols-3 xl:max-w-5xl">
          <Price
            label={`Até ${kmLabel(tariff.included_distance_m / 1000)} km`}
            value={brl(tariff.base_fare_cents)}
            note="tarifa mínima da corrida"
          />
          <Price
            label={`De ${kmLabel(tariff.included_distance_m / 1000)} a ${kmLabel(tariff.tier1_km)} km`}
            value={`+${brl(tariff.tier1_per_km_cents)}`}
            note="por km iniciado"
          />
          <Price
            label={`Acima de ${kmLabel(tariff.tier1_km)} km`}
            value={`+${brl(tariff.tier2_per_km_cents)}`}
            note="por km iniciado"
          />
        </div>
        <motion.div {...fade} className="card mx-auto mt-5 max-w-4xl p-5 xl:max-w-5xl">
          <p className="text-center text-sm font-bold">Exemplos pela rota real</p>
          <div className="mt-3 grid grid-cols-2 gap-3 text-center sm:grid-cols-4">
            {[5, 10, 14, 20].map((km) => (
              <div key={km} className="rounded-2xl bg-brand-bg px-3 py-3">
                <p className="text-xs font-semibold text-brand-muted">Rota de {km} km</p>
                <p className="font-display text-xl font-extrabold text-brand-orange">
                  {brl(fareForDistance(km * 1000, tariff))}
                </p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-center text-sm text-brand-muted">
            Mensalidade do lojista: <b className="text-brand-black">R$ 0</b>, sem fidelidade.
            Valor mínimo de {brl(tariff.base_fare_cents)} e máximo de {brl(tariff.max_fare_cents)} por entrega.
            Você vê o preço exato antes de confirmar a chamada.
          </p>
        </motion.div>
      </section>

      {/* CRÉDITOS DO LOJISTA — taxa embutida nos pacotes */}
      <section id="creditos" className="scroll-mt-24 bg-brand-bg py-20 md:py-28">
        <div className="mx-auto max-w-6xl xl:max-w-7xl px-5">
          <div className="flex items-end justify-center gap-6">
            <motion.div {...fade} className="max-w-2xl text-center sm:text-left">
              <p className="text-sm font-bold uppercase tracking-wider text-brand-orange">Créditos para lojista</p>
              <h2 className="mt-2 text-3xl font-extrabold md:text-4xl">Recarregue sua carteira, taxa já inclusa</h2>
              <p className="mt-3 text-brand-muted">
                Sem mensalidade para a loja: você recarrega créditos e cada corrida debita o valor da rota.
                A taxa de serviço já está <b className="text-brand-black">embutida no valor pago</b> — nada a mais,
                e quanto maior a recarga, menor a taxa. O saldo que sobra fica na carteira para as próximas corridas.
              </p>
            </motion.div>
            <motion.div {...fade} className="hidden shrink-0 sm:block"><Mascot art="comemoracao" className="h-40 md:h-48" /></motion.div>
          </div>

          {/* Celular: pacotes em cartões, sem rolagem lateral de tabela */}
          <div className="mx-auto mt-12 grid max-w-4xl gap-3 sm:hidden">
            {packages.map((p) => (
              <div key={p.id} className="card p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold">{p.name}</span>
                  {p.badge && <span className="rounded-full bg-go-gradient px-2 py-0.5 text-caption font-extrabold uppercase tracking-wide text-white">{p.badge}</span>}
                </div>
                <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
                  <div><p className="text-caption font-bold uppercase tracking-wide text-brand-muted">Você paga</p>
                    <p className="font-display text-lg font-extrabold text-brand-orange">{brl(p.amount_cents)}</p></div>
                  <div><p className="text-caption font-bold uppercase tracking-wide text-brand-muted">Saldo que entra</p>
                    <p className="font-display text-lg font-extrabold text-emerald-700">{brl(p.credits_cents)}</p></div>
                  <div><p className="text-caption font-bold uppercase tracking-wide text-brand-muted">Taxa inclusa</p>
                    <p className="font-semibold text-brand-muted">{courierSub.recharge_fee && p.fee_cents > 0 ? `${pctFromBps(p.fee_bps)} · ${brl(p.fee_cents)}` : 'Sem taxa'}</p></div>
                  <div><p className="text-caption font-bold uppercase tracking-wide text-brand-muted">Na tarifa mínima</p>
                    <p className="font-semibold">até {ridesForBalance(p.credits_cents, tariff.base_fare_cents)} corridas</p></div>
                </div>
              </div>
            ))}
          </div>

          <motion.div {...fade} className="card mx-auto mt-12 hidden max-w-4xl overflow-hidden p-0 sm:block xl:max-w-5xl">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-sm">
                <thead>
                  <tr className="border-b border-black/5 bg-brand-black text-xs uppercase tracking-wide text-white/70">
                    <th className="px-5 py-4 font-semibold">Pacote</th>
                    <th className="px-5 py-4 font-semibold">Você paga</th>
                    <th className="px-5 py-4 font-semibold">Taxa inclusa</th>
                    <th className="px-5 py-4 font-semibold">Saldo que entra</th>
                    <th className="px-5 py-4 font-semibold">Na tarifa mínima</th>
                  </tr>
                </thead>
                <tbody>
                  {packages.map((p) => (
                    <tr key={p.id} className="border-b border-black/5 last:border-0 hover:bg-brand-bg/70">
                      <td className="px-5 py-4">
                        <span className="font-bold">{p.name}</span>
                        {p.badge && (
                          <span className="ml-2 inline-block rounded-full bg-go-gradient px-2 py-0.5 align-middle text-caption font-extrabold uppercase tracking-wide text-white">
                            {p.badge}
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-4 font-display text-lg font-extrabold text-brand-orange">{brl(p.amount_cents)}</td>
                      <td className="px-5 py-4 text-brand-muted">
                        {courierSub.recharge_fee && p.fee_cents > 0
                          ? `${pctFromBps(p.fee_bps)} · ${brl(p.fee_cents)}`
                          : 'Sem taxa'}
                      </td>
                      <td className="px-5 py-4 font-display text-lg font-extrabold text-emerald-700">{brl(p.credits_cents)}</td>
                      <td className="px-5 py-4 font-semibold">
                        até {ridesForBalance(p.credits_cents, tariff.base_fare_cents)} corridas
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </motion.div>

          <motion.div {...fade} className="mx-auto mt-5 grid max-w-4xl gap-5 sm:grid-cols-3 xl:max-w-5xl">
            <div className="card p-5 text-center">
              <p className="font-display text-2xl font-extrabold">Recarga personalizada</p>
              <p className="mt-1 text-sm text-brand-muted">
                A partir de {brl(customMin)}, com a taxa da faixa calculada na hora, antes de pagar.
              </p>
            </div>
            <div className="card p-5 text-center">
              <p className="font-display text-2xl font-extrabold">Nada a mais</p>
              <p className="mt-1 text-sm text-brand-muted">
                Você paga só o valor do pacote: a taxa já está dentro dele, discriminada na tabela.
              </p>
            </div>
            <div className="card p-5 text-center">
              <p className="font-display text-2xl font-extrabold">Saldo não vence na corrida</p>
              <p className="mt-1 text-sm text-brand-muted">
                Sobrou crédito? Ele permanece na carteira da loja para as próximas entregas.
              </p>
            </div>
          </motion.div>

          <div className="mt-8 text-center">
            <Link to="/cadastro/lojista"><Button size="lg">Cadastrar minha loja <ArrowRight className="h-5 w-5" /></Button></Link>
          </div>
        </div>
      </section>

      {/* VANTAGENS */}
      <section aria-label="Vantagens" className="mx-auto max-w-6xl xl:max-w-7xl px-5 pb-20">
        <div className="grid gap-5 sm:grid-cols-2 md:auto-rows-fr md:grid-cols-4">
          <motion.div {...fade} className="card flex h-full min-h-[13rem] flex-col items-center gap-4 p-6 text-center sm:flex-row sm:gap-6 sm:p-8 sm:text-left md:col-span-2">
            <Mascot art="rastreamento" className="h-36 shrink-0 sm:h-44" />
            <div className="min-w-0 flex-1">
              <h3 className="text-xl font-bold">Você vê tudo no mapa</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-brand-muted">Entregadores disponíveis, ocupados e offline em tempo real, rota traçada nas ruas e cada parada confirmada na ordem.</p>
            </div>
          </motion.div>
          <Feature icon={<Clock className="h-6 w-6" />} title="Rápido" text="Busca por proximidade com raio progressivo: a chamada só toca para quem está disponível." />
          <Feature icon={<ShieldCheck className="h-6 w-6" />} title="Seguro" text="Foto do rosto legível, documentos verificados e dados protegidos." />
          <Feature icon={<CreditCard className="h-6 w-6" />} title="Créditos do app" text={courierSub.recharge_fee
            ? 'Cada corrida debita o saldo da loja. A recarga é via Pix ou cartão, com a taxa já inclusa no valor e menor nas recargas maiores.'
            : 'Cada corrida debita o saldo de créditos da loja, recarregado via Pix ou cartão.'} />
          <Feature icon={<Wallet className="h-6 w-6" />} title="Lojista sem mensalidade" text="Pague apenas pelas entregas feitas, pelo preço da rota real." />
          <motion.div {...fade} className="card flex h-full min-h-[13rem] flex-col items-center gap-4 p-6 text-center sm:flex-row sm:gap-6 sm:p-8 sm:text-left md:col-span-2">
            <Mascot art="estrela" className="h-36 shrink-0 sm:h-44" />
            <div className="min-w-0 flex-1">
              <h3 className="text-xl font-bold">Desafios para quem entrega</h3>
              <p className="mt-1.5 text-sm leading-relaxed text-brand-muted">Metas com benefícios lançados pela plataforma: completou, o bônus cai no saldo do entregador.</p>
            </div>
          </motion.div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl xl:max-w-7xl px-5 pb-20">
        <motion.div {...fade} className="card flex flex-col items-center gap-4 p-6 text-center sm:flex-row sm:gap-6 sm:p-8 sm:text-left md:gap-10">
          <Mascot art="chuva" className="h-36 shrink-0 sm:h-48" />
          <div className="min-w-0 flex-1">
            <h3 className="text-xl font-extrabold md:text-2xl">Chuva ou sol, você não para de vender</h3>
            <p className="mt-1.5 max-w-lg text-sm leading-relaxed text-brand-muted">O tempo virou? Chame um motoboy da loja mesmo, sem sair no tempo e sem deixar o cliente esperando.</p>
          </div>
        </motion.div>
      </section>

      {/* FAQ — duas colunas na largura do container (desktop/tablet);
          colunas independentes: abrir uma resposta não empurra a outra. */}
      <section id="faq" className="scroll-mt-24 bg-brand-bg py-20 md:py-24">
        <div className="mx-auto max-w-6xl xl:max-w-7xl px-5">
          <div className="flex items-end justify-between gap-6">
            <motion.div {...fade} className="max-w-2xl">
              <p className="text-sm font-bold uppercase tracking-wider text-brand-orange">Dúvidas frequentes</p>
              <h2 className="mt-2 text-3xl font-extrabold md:text-4xl">Perguntas e respostas</h2>
              <p className="mt-3 text-brand-muted">Para lojistas e entregadores: preço, pagamento, assinatura e como acompanhar cada entrega.</p>
            </motion.div>
            <motion.div {...fade} className="hidden shrink-0 sm:block"><Mascot art="atendimento" className="h-36 md:h-44" /></motion.div>
          </div>
          <div className="mt-10 grid items-start gap-4 md:grid-cols-2 md:gap-5">
            {[faqs.slice(0, 5), faqs.slice(5)].map((column, col) => (
              <div key={col} className="space-y-3 md:space-y-4">
                {column.map(([q, a]) => (
                  <motion.details
                    key={q}
                    {...fade}
                    className="card group p-5 transition-colors hover:border-brand-orange/30 open:border-brand-orange/40 open:bg-brand-orangeSoft/40"
                  >
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-xl font-bold marker:hidden focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand-orange/25 [&::-webkit-details-marker]:hidden">
                      <span>{q}</span>
                      <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-orangeSoft text-brand-orangeDeep transition-transform duration-300 group-open:rotate-180 motion-reduce:transition-none">
                        <ChevronDown className="h-5 w-5" />
                      </span>
                    </summary>
                    <p className="mt-3 border-t border-black/5 pt-3 text-sm leading-relaxed text-brand-muted">{a}</p>
                  </motion.details>
                ))}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA — grupo mascote+texto centrado no container (sem vão no meio
          no desktop); no mobile o mascote aparece compacto, sobre o chão,
          e os botões empilham em largura confortável. */}
      <section className="px-5 py-12 sm:py-16 md:py-20">
        <div className="relative mx-auto flex max-w-6xl flex-col items-center justify-center gap-5 overflow-hidden rounded-4xl bg-go-gradient px-6 py-8 text-center text-white sm:gap-8 sm:px-10 sm:py-12 md:flex-row md:gap-10 md:px-12 md:text-left lg:gap-16 lg:px-16 xl:max-w-7xl">
          <Mascot art="acenando" className="h-32 shrink-0 sm:h-44 md:h-56 lg:h-72" />
          <div className="w-full min-w-0 max-w-2xl md:flex-1">
            <h2 className="text-balance text-[26px] font-extrabold leading-tight sm:text-4xl lg:text-5xl">Vamos mais longe juntos.</h2>
            <p className="mx-auto mt-3 max-w-xl text-white/90 md:mx-0 lg:text-lg">Entregas rápidas para quem vende e oportunidades para quem entrega.</p>
            <div className="mx-auto mt-6 flex w-full max-w-sm flex-col gap-3 sm:max-w-none sm:flex-row sm:justify-center md:mx-0 md:justify-start lg:mt-8">
              <Link to="/cadastro/lojista" className="w-full sm:w-auto"><Button size="lg" variant="dark" block className="sm:min-w-44">Sou lojista</Button></Link>
              <Link to="/cadastro/entregador" className="w-full sm:w-auto"><Button size="lg" variant="outlineDark" block className="sm:min-w-44">Sou entregador</Button></Link>
            </div>
          </div>
        </div>
      </section>

      </main>
      <footer className="border-t border-black/5 bg-brand-bg">
        <div className="mx-auto grid max-w-6xl xl:max-w-7xl gap-10 px-5 py-12 md:grid-cols-4">
          <div>
            <Logo size={30} />
            <p className="mt-3 max-w-xs text-sm text-brand-muted">Você vende. A gente entrega. Motoboys sob demanda para o seu negócio, com preço pela rota real.</p>
            <a href="mailto:contato@goleva.com.br" className="mt-4 inline-flex items-center gap-2 text-sm font-semibold text-brand-black hover:text-brand-orange">
              <Mail className="h-4 w-4 text-brand-orange" /> contato@goleva.com.br
            </a>
          </div>
          <nav aria-label="Produto">
            <h3 className="text-sm font-bold uppercase tracking-wider">Produto</h3>
            <ul className="mt-3 space-y-2 text-sm text-brand-muted">
              <li><a href="#como-funciona" className="hover:text-brand-black">Como funciona</a></li>
              <li><a href="#precos" className="hover:text-brand-black">Preços</a></li>
              <li><a href="#creditos" className="hover:text-brand-black">Créditos do lojista</a></li>
              <li><a href="#faq" className="hover:text-brand-black">Dúvidas frequentes</a></li>
            </ul>
          </nav>
          <nav aria-label="Comece agora">
            <h3 className="text-sm font-bold uppercase tracking-wider">Comece agora</h3>
            <ul className="mt-3 space-y-2 text-sm text-brand-muted">
              <li><Link to="/cadastro/lojista" className="hover:text-brand-black">Cadastrar minha loja</Link></li>
              <li><Link to="/cadastro/entregador" className="hover:text-brand-black">Ser entregador</Link></li>
              <li><Link to={ready ? '/app' : '/entrar'} className="hover:text-brand-black">Entrar</Link></li>
            </ul>
          </nav>
          <nav aria-label="Legal">
            <h3 className="text-sm font-bold uppercase tracking-wider">Legal</h3>
            <ul className="mt-3 space-y-2 text-sm text-brand-muted">
              <li><Link to="/termos" state={{ from: '/' }} className="hover:text-brand-black">Termos de uso</Link></li>
              <li><Link to="/privacidade" state={{ from: '/' }} className="hover:text-brand-black">Privacidade</Link></li>
              <li><a href="#top" className="hover:text-brand-black">Voltar ao topo</a></li>
            </ul>
          </nav>
        </div>
        <div className="border-t border-black/5">
          <p className="mx-auto max-w-6xl xl:max-w-7xl px-5 py-5 text-center text-sm text-brand-muted md:text-left">© {new Date().getFullYear()} GOLEVA. Todos os direitos reservados.</p>
        </div>
      </footer>
    </div>
  );
}

function Price({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <motion.div {...fade} className="card p-6 text-center">
      <p className="text-sm font-medium text-brand-muted">{label}</p>
      <p className="mt-2 font-display text-4xl font-extrabold">{value}</p>
      <p className="mt-1 text-sm text-brand-muted">{note}</p>
    </motion.div>
  );
}
