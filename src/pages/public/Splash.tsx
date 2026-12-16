import { useFeatureReleased } from '@/hooks/useAppVersion';
import { apiGet } from '@/lib/api';
import { publicUrl } from '@/lib/storage';
import { useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import logoMark from '@/assets/logo-mark.webp';
import { homeFor, useAuth } from '@/context/AuthProvider';
import { Mascot } from '@/components/brand';

/** Splash do app instalado (start_url): verifica a sessão e encaminha. */
export default function Splash() {
  const { loading, session, profile } = useAuth();
  const [params] = useSearchParams();
  const deliveryId = params.get('entrega');
  const ready = useFeatureReleased('1.2.0');
  const shop=useFeatureReleased('1.3.0') && profile?.role==='merchant';
  const [art, setArt] = useState<string | null>(null);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    const read=(screen:string)=>apiGet<{images:Record<string,string|null>}>('/public/'+screen,{auth:false});
    Promise.all([read('splash'),shop?read('merchant-entry').catch(()=>null):null])
      .then(([general,custom]) => {
        const slot = innerWidth < 768 ? 'mobile' : innerWidth < 1024 ? 'tablet' : 'desktop';
        const url = publicUrl('splash', custom?.images[slot] || general.images[slot]);
        if (!active || !url) return;
        const img = new Image();
        img.onload = () => { if (active) setArt(url); };
        img.src = url;
      }).catch(() => undefined);
    return () => { active = false; };
  }, [ready,shop]);
  const [minTime, setMinTime] = useState(false);
  useEffect(() => { const t = setTimeout(() => setMinTime(true), 600); return () => clearTimeout(t); }, []);

  if (minTime && !loading && (!session || profile)) {
    if (session && profile && deliveryId) {
      return <Navigate to={profile.role === 'merchant' ? `/lojista/entregas/${deliveryId}` : `/entregador/entrega/${deliveryId}`} replace />;
    }
    return <Navigate to={session ? homeFor(profile?.role) : '/boas-vindas'} replace />;
  }
  if (art) return <img src={art} alt="GO Delivery" className="h-dvh w-full bg-black object-contain" />;
  return (
    <div className="relative grid h-dvh place-items-center overflow-hidden bg-brand-black">
      <div className="absolute h-[420px] w-[420px] rounded-full bg-brand-orange/20 blur-[100px]" />
      <div className="relative flex flex-col items-center">
        <motion.img src={logoMark} alt="GO Delivery" className="h-28 w-auto"
          initial={{ opacity: 0, scale: 0.6, rotate: -12 }} animate={{ opacity: 1, scale: 1, rotate: 0 }}
          transition={{ type: 'spring', damping: 14, stiffness: 120 }} />
        <motion.div initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.25 }}>
          <Mascot art={profile?.role === 'courier' ? 'entregador-perfil' : 'original'} className="mt-2 h-52" />
        </motion.div>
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
