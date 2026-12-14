import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider } from '@/context/AuthProvider';
import { ConfigMissing, FullScreenLoader, InstallPrompt, OfflineBanner, RequireRole } from '@/components/layout';
import { MapsProvider } from '@/components/map/MapView';
import { UpdateToast } from '@/components/UpdateToast';
import { isConfigured } from '@/lib/supabase';
import Landing from '@/pages/public/Landing';
import { Privacy, Terms } from '@/pages/public/Legal';
import { CheckEmail, ForgotPassword, Login, NotFound, ResetPassword } from '@/pages/public/Auth';

const Splash = lazy(() => import('@/pages/public/Splash'));
const Welcome = lazy(() => import('@/pages/public/Welcome'));
const MerchantSignup = lazy(() => import('@/pages/merchant/MerchantSignup'));
const MerchantHome = lazy(() => import('@/pages/merchant/MerchantHome'));
const MerchantDeliveries = lazy(() => import('@/pages/merchant/MerchantDeliveries'));
const DeliveryTracking = lazy(() => import('@/pages/merchant/DeliveryTracking'));
const MerchantFinance = lazy(() => import('@/pages/merchant/MerchantFinance'));
const MerchantProfile = lazy(() => import('@/pages/merchant/MerchantProfile'));
const CourierSignup = lazy(() => import('@/pages/courier/CourierSignup'));
const CourierOnboarding = lazy(() => import('@/pages/courier/CourierOnboarding'));
const CourierHome = lazy(() => import('@/pages/courier/CourierHome'));
const CourierDelivery = lazy(() => import('@/pages/courier/CourierDelivery'));
const CourierDeliveries = lazy(() => import('@/pages/courier/CourierDeliveries'));
const CourierEarnings = lazy(() => import('@/pages/courier/CourierEarnings'));
const CourierProfile = lazy(() => import('@/pages/courier/CourierProfile'));
const Notifications = lazy(() => import('@/pages/shared/Notifications'));

const PUBLIC_WITHOUT_BACKEND = ['/', '/termos', '/privacidade'];

function AppRoutes() {
  const { pathname } = useLocation();
  if (!isConfigured && !PUBLIC_WITHOUT_BACKEND.includes(pathname)) return <ConfigMissing />;
  return (
    <Suspense fallback={<FullScreenLoader />}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/app" element={<Splash />} />
        <Route path="/boas-vindas" element={<Welcome />} />
        <Route path="/entrar" element={<Login />} />
        <Route path="/recuperar-senha" element={<ForgotPassword />} />
        <Route path="/nova-senha" element={<ResetPassword />} />
        <Route path="/cadastro/lojista" element={<MerchantSignup />} />
        <Route path="/cadastro/entregador" element={<CourierSignup />} />
        <Route path="/cadastro/concluido" element={<CheckEmail />} />
        <Route path="/termos" element={<Terms />} />
        <Route path="/privacidade" element={<Privacy />} />

        <Route element={<RequireRole role="merchant" />}>
          <Route path="/lojista" element={<MerchantHome />} />
          <Route path="/lojista/entregas" element={<MerchantDeliveries />} />
          <Route path="/lojista/entregas/:id" element={<DeliveryTracking />} />
          <Route path="/lojista/financeiro" element={<MerchantFinance />} />
          <Route path="/lojista/perfil" element={<MerchantProfile />} />
          <Route path="/lojista/notificacoes" element={<Notifications />} />
        </Route>

        <Route element={<RequireRole role="courier" />}>
          <Route path="/entregador" element={<CourierHome />} />
          <Route path="/entregador/cadastro" element={<CourierOnboarding />} />
          <Route path="/entregador/entrega/:id" element={<CourierDelivery />} />
          <Route path="/entregador/entregas" element={<CourierDeliveries />} />
          <Route path="/entregador/ganhos" element={<CourierEarnings />} />
          <Route path="/entregador/perfil" element={<CourierProfile />} />
          <Route path="/entregador/notificacoes" element={<Notifications />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <MapsProvider>
          <OfflineBanner />
          <AppRoutes />
          <InstallPrompt />
          <UpdateToast />
        </MapsProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
