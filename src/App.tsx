import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider } from '@/context/AuthProvider';
import { ConfigMissing, FullScreenLoader, InstallPrompt, MerchantShell, OfflineBanner, RequireRole } from '@/components/layout';
import { MapsProvider } from '@/components/map/MapView';
import { UpdateToast } from '@/components/UpdateToast';
import { PreviewBanner } from '@/components/PreviewBanner';
import { PushPromptOnce } from '@/components/PushPrompt';
import { CourierTrackingMount } from '@/components/CourierTrackingMount';
import { isConfigured } from '@/lib/api';
import Landing from '@/pages/public/Landing';
import { Privacy, Terms } from '@/pages/public/Legal';
import { CheckEmail, ForgotPassword, Login, NotFound, ResetPassword } from '@/pages/public/Auth';

const Splash = lazy(() => import('@/pages/public/Splash'));
const Welcome = lazy(() => import('@/pages/public/Welcome'));
const MerchantSignup = lazy(() => import('@/pages/merchant/MerchantSignup'));
const MerchantHome = lazy(() => import('@/pages/merchant/MerchantHome'));
const MerchantDeliveries = lazy(() => import('@/pages/merchant/MerchantDeliveries'));
const MerchantCouriers = lazy(() => import('@/pages/merchant/MerchantCouriers'));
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
const AdminLayout = lazy(() => import('@/pages/admin/AdminLayout'));
const AdminDashboard = lazy(() => import('@/pages/admin/AdminDashboard'));
const AdminFirstAccess = lazy(() => import('@/pages/admin/AdminAccess').then((m) => ({ default: m.AdminFirstAccess })));
const AdminAcceptInvite = lazy(() => import('@/pages/admin/AdminAccess').then((m) => ({ default: m.AdminAcceptInvite })));
const AdminCouriers = lazy(() => import('@/pages/admin/AdminPeople').then((m) => ({ default: m.AdminCouriers })));
const AdminMerchants = lazy(() => import('@/pages/admin/AdminPeople').then((m) => ({ default: m.AdminMerchants })));
const AdminDeliveries = lazy(() => import('@/pages/admin/AdminOps').then((m) => ({ default: m.AdminDeliveries })));
const AdminFinance = lazy(() => import('@/pages/admin/AdminOps').then((m) => ({ default: m.AdminFinance })));
const AdminBroadcast = lazy(() => import('@/pages/admin/AdminBroadcast').then((m) => ({ default: m.AdminBroadcast })));
const AdminRelease = lazy(() => import('@/pages/admin/AdminRelease').then((m) => ({ default: m.AdminRelease })));
const AdminPricing = lazy(() => import('@/pages/admin/AdminSystem').then((m) => ({ default: m.AdminPricing })));
const AdminSettings = lazy(() => import('@/pages/admin/AdminSystem').then((m) => ({ default: m.AdminSettings })));
const AdminDynamics = lazy(() => import('@/pages/admin/AdminSystem').then((m) => ({ default: m.AdminDynamics })));
const AdminTeam = lazy(() => import('@/pages/admin/AdminSystem').then((m) => ({ default: m.AdminTeam })));
const AdminAudit = lazy(() => import('@/pages/admin/AdminSystem').then((m) => ({ default: m.AdminAudit })));
const RequirePerm = lazy(() => import('@/pages/admin/AdminLayout').then((m) => ({ default: m.RequirePerm })));
const RequireSuperAdmin = lazy(() => import('@/pages/admin/AdminLayout').then((m) => ({ default: m.RequireSuperAdmin })));

const PUBLIC_WITHOUT_BACKEND = ['/', '/termos', '/privacidade'];

function AppRoutes() {
  const { pathname } = useLocation();
  if (!isConfigured && !PUBLIC_WITHOUT_BACKEND.includes(pathname)) return <ConfigMissing />;
  return (
    <>
    <CourierTrackingMount />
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
          <Route element={<MerchantShell />}>
          <Route path="/lojista" element={<MerchantHome />} />
          <Route path="/lojista/entregadores" element={<MerchantCouriers />} />
          <Route path="/lojista/entregas" element={<MerchantDeliveries />} />
          <Route path="/lojista/entregas/:id" element={<DeliveryTracking />} />
          <Route path="/lojista/financeiro" element={<MerchantFinance />} />
          <Route path="/lojista/perfil" element={<MerchantProfile />} />
          <Route path="/lojista/notificacoes" element={<Notifications />} />
          </Route>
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
        <Route path="/admin/primeiro-acesso" element={<AdminFirstAccess />} />
        <Route path="/admin/convite/:token" element={<AdminAcceptInvite />} />
        <Route element={<RequireRole role="admin" />}>
          <Route element={<AdminLayout />}>
            <Route path="/admin" element={<RequirePerm perm="dashboard"><AdminDashboard /></RequirePerm>} />
            <Route path="/admin/motoboys" element={<RequirePerm perm="couriers"><AdminCouriers /></RequirePerm>} />
            <Route path="/admin/lojistas" element={<RequirePerm perm="merchants"><AdminMerchants /></RequirePerm>} />
            <Route path="/admin/entregas" element={<RequirePerm perm="deliveries"><AdminDeliveries /></RequirePerm>} />
            <Route path="/admin/financeiro" element={<RequirePerm perm="finance"><AdminFinance /></RequirePerm>} />
            <Route path="/admin/avisos" element={<RequirePerm perm="broadcast"><AdminBroadcast /></RequirePerm>} />
            <Route path="/admin/tarifas" element={<RequirePerm perm="pricing"><AdminPricing /></RequirePerm>} />
            <Route path="/admin/configuracoes" element={<RequirePerm perm="settings"><AdminSettings /></RequirePerm>} />
            <Route path="/admin/equipe" element={<RequirePerm perm="team"><AdminTeam /></RequirePerm>} />
            <Route path="/admin/auditoria" element={<RequirePerm perm="audit"><AdminAudit /></RequirePerm>} />
            <Route path="/admin/atualizacoes" element={<Navigate to="/admin/versao" replace />} />
            <Route path="/admin/versao" element={<RequireSuperAdmin><AdminRelease /></RequireSuperAdmin>} />
            <Route path="/admin/dinamica" element={<RequireSuperAdmin><AdminDynamics /></RequireSuperAdmin>} />
          </Route>
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <MapsProvider>
          <OfflineBanner />
          <AppRoutes />

          <InstallPrompt legacy />
          <PushPromptOnce />
          <UpdateToast />
          <PreviewBanner />
        </MapsProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
