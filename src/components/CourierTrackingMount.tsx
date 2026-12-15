import { useLocation } from 'react-router-dom';
import { useAuth } from '@/context/AuthProvider';
import { useCourier } from '@/hooks/useCourier';
import { useCourierTracking } from '@/hooks/useCourierTracking';

function Mount() {
  const { pathname } = useLocation();
  const { courier, activeId } = useCourier();
  const ownScreen = pathname === '/entregador' || pathname.startsWith('/entregador/entrega/');
  useCourierTracking(!ownScreen && (!!courier?.is_online || !!activeId), !!activeId);
  return null;
}

/**
 * Mantém o envio de localização do motoboy online em qualquer tela dele
 * (ganhos, perfil, entregas...), não só na home/entrega — senão o GPS
 * "envelhece" e ele some do mapa do lojista.
 */
export function CourierTrackingMount() {
  const { profile } = useAuth();
  if (profile?.role !== 'courier') return null;
  return <Mount />;
}
