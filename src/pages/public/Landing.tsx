import { useFeatureReleased } from '@/hooks/useAppVersion';
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  ArrowRight, BadgeCheck, Bike, Clock, CreditCard, MapPinned, Radar, Route, ShieldCheck, Smartphone, Store, Wallet, Zap,
} from 'lucide-react';
import { Logo, Mascot } from '@/components/brand';
import { Button } from '@/components/ui';
import { apiGet, isConfigured } from '@/lib/api';
import { brl } from '@/lib/format';

interface Tariff { base_fare_cents: number; included_distance_m: number; per_km_cents: number; platform_fee_bps: number }

const fade = { initial: { opacity: 0, y: 24 }, whileInView: { opacity: 1, y: 0 }, viewport: { once: true, margin: '-60px' }, transition: { duration: 0.5 } };

function Feature({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <motion.div {...fade} className="card h-full p-6">
      <div className="grid h-12 w-12 place-items-center rounded-2xl bg-orange-50 text-brand-orange">{icon}</div>
      <h3 className="mt-4 text-lg font-bold">{title}</h3>
      <p className="mt-1.5 text-sm leading-relaxed text-brand-muted">{text}</p>
    </motion.div>
  );
}

function StepItem({ n, title, text }: { n: number; title: string; text: string }) {
  return (
    <motion.div {...fade} className="flex gap-4">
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
  const [tariff, setTariff] = useState<Tariff | null>(null);
  // Mensalidade e dias grátis do entregador vêm de /monetization/public
  // (configuráveis pelo admin: período grátis de 1 dia até quantos ele
  // decidir). Antes da resposta, não promete dias grátis.
  const [courierSub, setCourierSub] = useState({ cents: 9990, trial_enabled: false, trial_days: 0, recharge_fee: false });
  useEffect(() => {
    if (!isConfigured) return;
    apiGet<{ pricing: Tariff }>('/pricing', { auth: false })
      .then((data) => setTariff(data.pricing ?? null))
      .catch(() => undefined);
    apiGet<{
      subscription: { enabled: boolean; price_cents: number; trial_enabled: boolean; trial_days: number };
      recharge: { fee_enabled: boolean };
    }>('/monetization/public', { auth: false })
      .then((data) => {
        if (data.subscription) {
          setCourierSub({
            cents: data.subscription.price_cents,
            trial_enabled: data.subscription.trial_enabled,
            trial_days: data.subscription.trial_days,
            recharge_fee: !!data.recharge?.fee_enabled,
          });
        }
      })
      .catch(() => undefined);
  }, []);
  const monthly = brl(courierSub.cents);
  const trialText = courierSub.trial_enabled && courierSub.trial_days > 0
    ? ` Experimente ${courierSub.trial_days} dias grátis!` : '';

  return (
    <div id="top" className="min-h-dvh bg-white">
      {/* NAV */}
      <header className="fixed inset-x-0 top-0 z-30">
        <div className="mx-auto mt-3 flex max-w-6xl items-center justify-between rounded-2xl bg-brand-black/70 px-4 py-2.5 backdrop-blur-xl md:mt-4 md:px-6">
          <Logo dark size={30} />
          <nav aria-label="Seções da página" className="hidden items-center gap-7 text-sm font-medium text-white/75 md:flex">
            <a href="#como-funciona" className="hover:text-white">Como funciona</a>
            <a href="#lojistas" className="hover:text-white">Para lojistas</a>
            <a href="#entregadores" className="hover:text-white">Para entregadores</a>
            <a href="#precos" className="hover:text-white">Preços</a>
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
      <section className="relative overflow-hidden bg-brand-black pb-20 pt-28 text-white md:pb-28 md:pt-36">
        <div className="pointer-events-none absolute -left-40 -top-40 h-[520px] w-[520px] rounded-full bg-brand-orange/25 blur-[120px]" />
        <div className="pointer-events-none absolute -bottom-40 right-0 h-[460px] w-[460px] rounded-full bg-brand-yellow/15 blur-[120px]" />
        <div className="relative mx-auto grid max-w-6xl items-center gap-10 px-5 md:grid-cols-2">
          <motion.div initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6 }}>
            <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-brand-yellow">
              <Zap className="h-3.5 w-3.5" /> Entregas sob demanda para o seu negócio
            </span>
            <h1 className="mt-5 text-[44px] font-extrabold leading-[1.02] md:text-6xl">
              Você vende.<br /><span className="text-gradient">A gente entrega.</span>
            </h1>
            <p className="mt-5 max-w-md text-lg text-white/70">
              A GO Delivery conecta seu estabelecimento a motoboys disponíveis na região em segundos. Lojista sem mensalidade, sem complicação: chamou, chegou.
            </p>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Link to="/cadastro/lojista"><Button size="lg" block className="sm:w-auto"><Store className="h-5 w-5" />Sou lojista</Button></Link>
              <Link to="/cadastro/entregador"><Button size="lg" variant="outline" block className="border-white/15 bg-white/5 text-white hover:bg-white/10 sm:w-auto"><Bike className="h-5 w-5" />Sou entregador</Button></Link>
            </div>
            <div className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm text-white/60">
              <span className="flex items-center gap-1.5"><Route className="h-4 w-4 text-brand-yellow" />Preço pela rota real</span>
              <span className="flex items-center gap-1.5"><MapPinned className="h-4 w-4 text-brand-yellow" />Rastreio ao vivo</span>
              <span className="flex items-center gap-1.5"><ShieldCheck className="h-4 w-4 text-brand-yellow" />Entregadores verificados</span>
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
              <p className="flex items-center gap-1.5 text-sm font-bold"><BadgeCheck className="h-4 w-4 text-emerald-600" />A caminho da coleta</p>
            </motion.div>
          </div>
        </div>
      </section>

      {/* CATEGORIAS */}
      <section className="mx-auto max-w-6xl px-5 pt-14 md:pt-20">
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
        <p className="mx-auto mt-6 max-w-xl text-center text-sm text-brand-muted">Qualquer estabelecimento pode chamar: a GO Delivery busca o motoboy e você acompanha tudo pelo mapa.</p>
      </section>

      {/* COMO FUNCIONA */}
      <section id="como-funciona" className="scroll-mt-24 mx-auto max-w-6xl px-5 py-20 md:py-28">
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
        <div className="mx-auto grid max-w-6xl items-center gap-12 px-5 md:grid-cols-2">
          <motion.div {...fade}>
            <p className="text-sm font-bold uppercase tracking-wider text-brand-orange">Para lojistas</p>
            <h2 className="mt-2 text-3xl font-extrabold md:text-4xl">Sua loja com entrega própria, sem frota própria</h2>
            <p className="mt-4 text-brand-muted">Restaurantes, farmácias, lojas, escritórios: qualquer estabelecimento pode chamar um motoboy quando precisar e pagar só pelo que usar.</p>
            <ul className="mt-6 space-y-3 text-sm">
              {['Endereço da loja salvo como ponto de coleta', 'Várias entregas acontecendo ao mesmo tempo', courierSub.recharge_fee
                ? 'Pagamento por Pix, cartão ou créditos — recarga com taxa de serviço transparente, menor quanto maior o valor'
                : 'Pagamento por Pix, cartão ou créditos do app', 'Relatórios em PDF e CSV de tudo que foi gasto'].map((t) => (
                <li key={t} className="flex items-center gap-2.5"><BadgeCheck className="h-5 w-5 text-brand-orange" />{t}</li>
              ))}
            </ul>
            <Link to="/cadastro/lojista"><Button size="lg" className="mt-8">Cadastrar minha loja <ArrowRight className="h-5 w-5" /></Button></Link>
          </motion.div>
          <motion.div {...fade} className="card mx-auto w-full max-w-sm p-5">
            <div className="flex items-center justify-between">
              <div><p className="text-xs text-brand-muted">Entrega GO001234</p><p className="font-bold">A caminho do destino</p></div>
              <span className="rounded-full bg-orange-50 px-2.5 py-1 text-xs font-bold text-brand-orange">Ao vivo</span>
            </div>
            <div className="mt-5 space-y-4">
              {['Solicitação criada', 'Entregador encontrado', 'Pedido coletado', 'A caminho do destino'].map((s, i) => (
                <div key={s} className="flex items-center gap-3">
                  <span className={`h-3 w-3 rounded-full ${i < 3 ? 'bg-brand-orange' : 'animate-pulse bg-brand-yellow'}`} />
                  <span className="text-sm">{s}</span>
                </div>
              ))}
            </div>
            <p className="mt-5 text-[11px] text-brand-muted">Ilustração da tela de acompanhamento.</p>
          </motion.div>
        </div>
      </section>

      {/* ENTREGADORES */}
      <section id="entregadores" className="scroll-mt-24 bg-brand-black py-20 text-white md:py-28">
        <div className="mx-auto grid max-w-6xl gap-12 px-5 md:grid-cols-2">
          <motion.div {...fade}>
            <p className="text-sm font-bold uppercase tracking-wider text-brand-yellow">Para entregadores</p>
            <h2 className="mt-2 text-3xl font-extrabold md:text-4xl">Você entrega. Você ganha. 100% é seu!</h2>
            <p className="mt-4 text-lg text-white/80">
              No GO Delivery, você recebe o valor integral de cada entrega. O cadastro é gratuito;
              para receber chamados de corridas, a assinatura é de apenas {monthly} por mês — faça
              quantas entregas quiser, sem pagar comissão por corrida.{trialText}
            </p>
            <p className="mt-3 text-white/65">Você vê quanto vai receber antes de aceitar. O ganho fica disponível no seu saldo assim que você finaliza a entrega.</p>
            <Link to="/cadastro/entregador"><Button size="lg" className="mt-8">Quero entregar <ArrowRight className="h-5 w-5" /></Button></Link>
            <motion.div {...fade} className="mt-10 hidden md:block"><Mascot art="corrida" className="h-64" /></motion.div>
          </motion.div>
          <div className="space-y-6">
            <StepItem n={1} title="Cadastre-se e envie seus documentos" text="CNH, documento da moto e uma selfie. Seus dados ficam em ambiente privado." />
            <StepItem n={2} title="Aguarde a verificação" text="Cadastro gratuito. Após a aprovação, com a assinatura ativa (ou no período grátis), você já pode ficar online e receber chamados." />
            <StepItem n={3} title="Aceite entregas perto de você" text="Valor integral do frete, distância e rota aparecem antes do aceite — sem comissão por corrida." />
            <StepItem n={4} title="Ganho no saldo na hora" text="Finalizou, o valor já aparece no seu saldo, com extrato detalhado de cada entrega." />
          </div>
        </div>
      </section>

      {/* PREÇOS */}
      <section id="precos" className="scroll-mt-24 mx-auto max-w-6xl px-5 py-20 md:py-28">
        <div className="flex items-end justify-center gap-6">
          <motion.div {...fade} className="hidden shrink-0 sm:block"><Mascot art="cupom" className="h-40 md:h-48" /></motion.div>
          <motion.div {...fade} className="max-w-2xl text-center sm:text-left">
            <p className="text-sm font-bold uppercase tracking-wider text-brand-orange">Preço justo e transparente</p>
            <h2 className="mt-2 text-3xl font-extrabold md:text-4xl">Você paga pela distância real percorrida</h2>
            <p className="mt-3 text-brand-muted">O valor é calculado no servidor pela rota nas ruas, nunca em linha reta. Pague com Pix, cartão ou créditos do app.</p>
          </motion.div>
        </div>
        <div className="mx-auto mt-12 grid max-w-3xl gap-5 md:grid-cols-3">
          {tariff ? (
            <>
              <Price label="Tarifa mínima" value={brl(tariff.base_fare_cents)} note={`até ${(tariff.included_distance_m / 1000).toLocaleString('pt-BR')} km`} />
              <Price label="Km adicional" value={brl(tariff.per_km_cents)} note="por quilômetro" />
              <Price label="Mensalidade do lojista" value="R$ 0" note="sem fidelidade" />
            </>
          ) : (
            <p className="col-span-3 text-center text-sm text-brand-muted">A tabela de preços aparece aqui assim que o sistema estiver conectado.</p>
          )}
        </div>
      </section>

      {/* VANTAGENS */}
      <section aria-label="Vantagens" className="mx-auto max-w-6xl px-5 pb-20">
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
          <Feature icon={<CreditCard className="h-6 w-6" />} title="Pix, cartão ou créditos" text={courierSub.recharge_fee
            ? 'Pague do jeito que preferir. Nos créditos, a taxa de recarga é transparente e menor nas recargas maiores.'
            : 'Pague do jeito que preferir, inclusive com saldo de créditos do app.'} />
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

      <section className="mx-auto max-w-6xl px-5 pb-20">
        <motion.div {...fade} className="card flex flex-col items-center gap-4 p-6 text-center sm:flex-row sm:gap-6 sm:p-8 sm:text-left md:gap-10">
          <Mascot art="chuva" className="h-36 shrink-0 sm:h-48" />
          <div className="min-w-0 flex-1">
            <h3 className="text-xl font-extrabold md:text-2xl">Chuva ou sol, você não para de vender</h3>
            <p className="mt-1.5 max-w-lg text-sm leading-relaxed text-brand-muted">O tempo virou? Chame um motoboy da loja mesmo, sem sair no tempo e sem deixar o cliente esperando.</p>
          </div>
        </motion.div>
      </section>

      {/* FAQ */}
      <section id="faq" className="scroll-mt-24 mx-auto max-w-3xl px-5 pb-20">
        <motion.div {...fade} className="text-center">
          <p className="text-sm font-bold uppercase tracking-wider text-brand-orange">Dúvidas frequentes</p>
          <h2 className="mt-2 text-3xl font-extrabold md:text-4xl">Perguntas e respostas</h2>
        </motion.div>
        <div className="mt-10 space-y-3">
          {[
            ['Quanto custa chamar um motoboy?', 'O valor é calculado pela rota real das ruas: tarifa mínima até a distância incluída e um valor por quilômetro adicional. Você vê o preço exato antes de confirmar a chamada, sem mensalidade para o lojista.'],
            ['Como pago a entrega?', `Com Pix, cartão ou créditos do app. Nos créditos, o saldo fica na sua loja e cada corrida debita o valor da rota.${courierSub.recharge_fee ? ' Na recarga de créditos há uma taxa de serviço transparente, exibida antes do pagamento — quanto maior a recarga, menor a taxa.' : ''}`],
            ['Posso mandar várias entregas na mesma rota?', 'Sim. Monte a rota com paradas 01, 02, 03 na ordem que o motoboy deve seguir, desenhando no mapa ou pelos endereços. O preço considera o trajeto completo.'],
            ['Como sei onde está meu pedido?', 'Você acompanha o entregador ao vivo no mapa, com a foto dele e o status de cada parada até a entrega ser finalizada.'],
            ['Sou entregador. Quanto eu ganho por entrega?', `100% do frete é seu: você recebe o valor integral de cada entrega, sem comissão por corrida. O cadastro é gratuito; para receber chamados, a assinatura é de apenas ${monthly} por mês.${courierSub.trial_enabled && courierSub.trial_days > 0 ? ` Experimente ${courierSub.trial_days} dias grátis!` : ''}`],
            ['Sou entregador. Quando recebo?', 'Assim que você finaliza a entrega, o ganho fica disponível no seu saldo, com extrato detalhado. Antes de aceitar, você vê valor, destino e paradas.'],
            ['Preciso instalar algum aplicativo?', 'Não precisa baixar de loja de aplicativos: a GO Delivery roda no navegador e pode ser instalada na tela inicial do celular, com notificações de chamados.'],
          ].map(([q, a]) => (
            <motion.details key={q} {...fade} className="card group p-5">
              <summary className="cursor-pointer list-none font-bold marker:hidden [&::-webkit-details-marker]:hidden">{q}</summary>
              <p className="mt-2 text-sm leading-relaxed text-brand-muted">{a}</p>
            </motion.details>
          ))}
        </div>
      </section>

      {/* CTA */}
      <section className="px-5 pb-20">
        <div className="relative mx-auto flex max-w-6xl items-center gap-8 overflow-hidden rounded-[2rem] bg-go-gradient px-6 py-14 text-center text-white md:px-12 md:text-left">
          <div className="hidden shrink-0 md:block"><Mascot art="acenando" className="h-64" /></div>
          <div className="mx-auto md:mx-0">
          <h2 className="text-3xl font-extrabold md:text-4xl">Vamos mais longe juntos.</h2>
          <p className="mx-auto mt-3 max-w-xl text-white/90 md:mx-0">Entregas rápidas para quem vende e oportunidades para quem entrega.</p>
          <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row md:justify-start">
            <Link to="/cadastro/lojista"><Button size="lg" variant="dark" block>Sou lojista</Button></Link>
            <Link to="/cadastro/entregador"><Button size="lg" variant="outline" block className="border-white/40 bg-white/10 text-white hover:bg-white/20">Sou entregador</Button></Link>
          </div>
          </div>
        </div>
      </section>

      </main>
      <footer className="border-t border-black/5 bg-brand-bg">
        <div className="mx-auto grid max-w-6xl gap-10 px-5 py-12 md:grid-cols-4">
          <div>
            <Logo size={30} />
            <p className="mt-3 max-w-xs text-sm text-brand-muted">Você vende. A gente entrega. Motoboys sob demanda para o seu negócio, com preço pela rota real.</p>
          </div>
          <nav aria-label="Produto">
            <h3 className="text-sm font-bold uppercase tracking-wider">Produto</h3>
            <ul className="mt-3 space-y-2 text-sm text-brand-muted">
              <li><a href="#como-funciona" className="hover:text-brand-black">Como funciona</a></li>
              <li><a href="#precos" className="hover:text-brand-black">Preços</a></li>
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
              <li><Link to="/termos" className="hover:text-brand-black">Termos de uso</Link></li>
              <li><Link to="/privacidade" className="hover:text-brand-black">Privacidade</Link></li>
              <li><a href="#top" className="hover:text-brand-black">Voltar ao topo</a></li>
            </ul>
          </nav>
        </div>
        <div className="border-t border-black/5">
          <p className="mx-auto max-w-6xl px-5 py-5 text-center text-sm text-brand-muted md:text-left">© {new Date().getFullYear()} GO Delivery. Todos os direitos reservados.</p>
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
