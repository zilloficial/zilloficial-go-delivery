import { useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import logoMark from '@/assets/logo-mark.webp';
import { homeFor, useAuth } from '@/context/AuthProvider';

/** Splash do app instalado (start_url): verifica a sessão e encaminha. */
export default function Splash() {
  const { loading, session, profile } = useAuth();
  const [params] = useSearchParams();
  const deliveryId = params.get('entrega');
  const [minTime, setMinTime] = useState(false);
  useEffect(() => { const t = setTimeout(() => setMinTime(true), 1400); return () => clearTimeout(t); }, []);

  if (minTime && !loading && (!session || profile)) {
    if (session && profile && deliveryId) {
      return <Navigate to={profile.role === 'merchant' ? `/lojista/entregas/${deliveryId}` : `/entregador/entrega/${deliveryId}`} replace />;
    }
    return <Navigate to={session ? homeFor(profile?.role) : '/boas-vindas'} replace />;
  }
  return (
    <div className="relative grid h-dvh place-items-center overflow-hidden bg-[#050505]">
      <div className="absolute h-[420px] w-[420px] rounded-full bg-brand-orange/20 blur-[100px]" />
      <div className="relative flex flex-col items-center">
        <motion.img src={logoMark} alt="GO Delivery" className="h-28 w-auto"
          initial={{ opacity: 0, scale: 0.6, rotate: -12 }} animate={{ opacity: 1, scale: 1, rotate: 0 }}
          transition={{ type: 'spring', damping: 14, stiffness: 120 }} />
        <motion.p initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.45 }}
          className="mt-8 font-display text-lg font-semibold text-white">
          Você vende. <span className="text-gradient">A gente entrega.</span>
        </motion.p>
        <div className="mt-10 h-1 w-28 overflow-hidden rounded-full bg-white/10">
          <motion.div className="h-full w-1/2 rounded-full bg-go-gradient" animate={{ x: ['-100%', '200%'] }} transition={{ duration: 1.1, repeat: Infinity, ease: 'easeInOut' }} />
        </div>
      </div>
    </div>
  );
}
