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
    /* Mesma regra do login/cadastro: tela fixa na viewport, página sem
       rolagem; se não couber, rola só o conteúdo por dentro. */
    <div className="relative h-[calc(100vh-var(--go-top-banner,0px))] h-[calc(100dvh-var(--go-top-banner,0px))] overflow-hidden bg-white">
      <div className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full bg-brand-yellow/30 blur-3xl" />
      <div className="pointer-events-none absolute -left-24 top-1/3 h-72 w-72 rounded-full bg-brand-orange/20 blur-3xl" />
      <div className="relative h-full min-h-0 overflow-y-auto overscroll-contain [-webkit-overflow-scrolling:touch]">
      <div className="mx-auto flex min-h-full w-full max-w-md flex-col [&>*]:shrink-0 px-6 safe-top [--safe-top-pad:1.25rem] md:max-w-lg">
        <Logo size={34} />
        <div className="flex min-h-0 flex-1 items-center justify-center py-3">
          <Mascot art="acenando" className="h-[30dvh] max-h-[320px]" />
        </div>
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}>
          <h1 className="text-[32px] font-extrabold leading-tight">Vamos mais longe juntos.</h1>
          <p className="mt-2 text-brand-muted">Entregas rápidas para quem vende e oportunidades para quem entrega.</p>
        </motion.div>
        <div className="mt-5 space-y-3">
          <Link to="/cadastro/lojista" className="block"><Button size="lg" block><Store className="h-5 w-5" />Sou lojista</Button></Link>
          <Link to="/cadastro/entregador" className="block"><Button size="lg" variant="dark" block><Bike className="h-5 w-5" />Sou entregador</Button></Link>
        </div>
        {shopEntry && (
          <div className="mt-4 flex flex-wrap justify-center gap-x-6 gap-y-2 text-center font-semibold text-brand-orange">
            <Link to="/entrar?loja=1">Entrar na minha loja</Link>
            <Link to="/entrar?entregador=1">Entrar como entregador</Link>
          </div>
        )}
        <InstallPrompt />
        <p className="mt-5 text-center text-sm text-brand-muted safe-bottom [--safe-bottom-pad:1.25rem]">
          Já possui uma conta? <Link to="/entrar" className="font-semibold text-brand-orange">Entrar</Link>
        </p>
      </div>
      </div>
    </div>
  );
}
