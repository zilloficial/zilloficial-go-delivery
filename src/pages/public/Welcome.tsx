import {useFeatureReleased} from '@/hooks/useAppVersion';
import { InstallPrompt } from '@/components/layout';
import { Link, Navigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Bike, Store } from 'lucide-react';
import { Logo, Mascot } from '@/components/brand';
import { Button } from '@/components/ui';
import { homeFor, useAuth } from '@/context/AuthProvider';

export default function Welcome() {
  const shopEntry=useFeatureReleased('1.3.0');
  const { session, profile } = useAuth();
  if (session && profile) return <Navigate to={homeFor(profile.role)} replace />;
  return (
    /* Tela fixa em 100dvh em qualquer celular: sem rolagem da página nem
       interna. Quem absorve a altura que sobra/falta é o mascote (área
       flexível min-h-0); título, espaçamentos e botões encolhem com clamp
       em dvh nas telas baixas antes de qualquer corte. */
    <div className="relative h-[calc(100vh-var(--go-top-banner,0px))] h-[calc(100dvh-var(--go-top-banner,0px))] overflow-hidden bg-white">
      <div className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-brand-yellow/30 blur-3xl" />
      <div className="pointer-events-none absolute -left-24 top-1/3 h-72 w-72 rounded-full bg-brand-orange/20 blur-3xl" />
      <div className="relative mx-auto flex h-full min-h-0 w-full max-w-md flex-col px-6 safe-top [--safe-top-pad:clamp(0.75rem,2dvh,1.25rem)] md:max-w-lg [@media(max-height:500px)]:max-w-2xl">
        <div className="shrink-0">
          <Logo size={34} />
        </div>
        {/* Mascote fluido: ocupa só a altura disponível entre logo e título,
            com teto de 320px e chão sob os pés; em tela baixa ele encolhe. */}
        <div className="flex min-h-0 flex-1 items-center justify-center py-[clamp(0.25rem,1.5dvh,0.75rem)] [&>span]:flex [&>span]:h-full [&>span]:items-end">
          <Mascot art="acenando" eager className="h-full max-h-[380px]" />
        </div>
        <motion.div className="shrink-0" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
          <h1 className="text-[clamp(1.625rem,4.4dvh,2.125rem)] font-extrabold leading-[1.08]">Vamos mais longe juntos.</h1>
          <p className="mt-1.5 text-[clamp(0.875rem,2dvh,1rem)] leading-snug text-brand-muted">Entregas rápidas para quem vende e oportunidades para quem entrega.</p>
        </motion.div>
        <div className="mt-[clamp(0.75rem,2.5dvh,1.25rem)] shrink-0 space-y-2.5 [@media(max-height:500px)]:grid [@media(max-height:500px)]:grid-cols-2 [@media(max-height:500px)]:gap-3 [@media(max-height:500px)]:space-y-0">
          <Link to="/cadastro/lojista" className="block"><Button size="lg" block className="h-[clamp(3rem,7dvh,3.5rem)]"><Store className="h-5 w-5" />Sou lojista</Button></Link>
          <Link to="/cadastro/entregador" className="block"><Button size="lg" variant="dark" block className="h-[clamp(3rem,7dvh,3.5rem)]"><Bike className="h-5 w-5" />Sou entregador</Button></Link>
        </div>
        {shopEntry && (
          <div className="mt-[clamp(0.5rem,1.8dvh,1rem)] flex shrink-0 flex-wrap justify-center gap-x-6 gap-y-1 text-center text-[clamp(0.875rem,2dvh,1rem)] font-semibold text-brand-orange">
            <Link to="/entrar?loja=1">Entrar na minha loja</Link>
            <Link to="/entrar?entregador=1">Entrar como entregador</Link>
          </div>
        )}
        <div className="shrink-0 [&>button]:mt-[clamp(0.5rem,1.8dvh,1rem)]">
          <InstallPrompt />
        </div>
        <p className="mt-[clamp(0.5rem,1.8dvh,1.25rem)] shrink-0 text-center text-sm text-brand-muted safe-bottom [--safe-bottom-pad:clamp(0.75rem,2dvh,1.25rem)]">
          Já possui uma conta? <Link to="/entrar" className="font-semibold text-brand-orange">Entrar</Link>
        </p>
      </div>
    </div>
  );
}
