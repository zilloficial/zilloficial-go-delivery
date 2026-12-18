import { lazy, Suspense, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AuthProvider } from '@/context/AuthProvider';
import { ConfigMissing, FullScreenLoader, InstallPrompt, MerchantShell, OfflineBanner, RequireRole, RequireRoles } from '@/components/layout';
import { UpdateToast } from '@/components/UpdateToast';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { PushPromptOnce } from '@/components/PushPrompt';
import { SignupInstallGate } from '@/components/InstallGate';
import { CourierTrackingMount } from '@/components/CourierTrackingMount';
import { apiPost, isConfigured } from '@/lib/api';
import { applyRouteMeta } from '@/lib/seo';
import Landing from '@/pages/public/Landing';
import { DeleteAccount, Privacy, Terms } from '@/pages/public/Legal';
import { CheckEmail, ConfirmEmail, ForgotPassword, Login, NotFound, ResetPassword } from '@/pages/public/Auth';

// Chunk antigo após deploy: tenta de novo uma vez; se persistir, o
// ErrorBoundary recarrega buscando a versão nova (nunca tela branca).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function lazyRetry<T extends { default: React.ComponentType<any> }>(load: () => Promise<T>) {
  return lazy(() => load().catch(() => new Promise<T>((resolve, reject) => {
    setTimeout(() => load().then(resolve, reject), 800);
  })));
}
const Splash = lazyRetry(() => import('@/pages/public/Splash'));
const Welcome = lazyRetry(() => import('@/pages/public/Welcome'));
const MerchantSignup = lazyRetry(() => import('@/pages/merchant/MerchantSignup'));
const MerchantHome = lazyRetry(() => import('@/pages/merchant/MerchantHome'));
const MerchantDeliveries = lazyRetry(() => import('@/pages/merchant/MerchantDeliveries'));
const MerchantCouriers = lazyRetry(() => import('@/pages/merchant/MerchantCouriers'));
const DeliveryTracking = lazyRetry(() => import('@/pages/merchant/DeliveryTracking'));
const MerchantFinance = lazyRetry(() => import('@/pages/merchant/MerchantFinance'));
const MerchantProfile = lazyRetry(() => import('@/pages/merchant/MerchantProfile'));
const MerchantIntegration = lazyRetry(() => import('@/pages/merchant/MerchantIntegration'));
const CourierSignup = lazyRetry(() => import('@/pages/courier/CourierSignup'));
const CourierOnboarding = lazyRetry(() => import('@/pages/courier/CourierOnboarding'));
const CourierHome = lazyRetry(() => import('@/pages/courier/CourierHome'));
const CourierDelivery = lazyRetry(() => import('@/pages/courier/CourierDelivery'));
const CourierDeliveries = lazyRetry(() => import('@/pages/courier/CourierDeliveries'));
const CourierEarnings = lazyRetry(() => import('@/pages/courier/CourierEarnings'));
const CourierProfile = lazyRetry(() => import('@/pages/courier/CourierProfile'));
const CourierSubscription = lazyRetry(() => import('@/pages/courier/CourierSubscription'));
const Notifications = lazyRetry(() => import('@/pages/shared/Notifications'));
const Occurrences = lazyRetry(() => import('@/pages/shared/Occurrences'));
const SupportChat = lazyRetry(() => import('@/pages/shared/SupportChat'));
const Community = lazyRetry(() => import('@/pages/shared/Community'));
const IntegrationDocs = lazyRetry(() => import('@/pages/shared/IntegrationDocs'));
const AdminCommunity = lazyRetry(() => import('@/pages/admin/AdminCommunity'));
const AdminPixRequests = lazyRetry(() => import('@/pages/admin/AdminPixRequests'));
const AdminLayout = lazyRetry(() => import('@/pages/admin/AdminLayout'));
const AdminDashboard = lazyRetry(() => import('@/pages/admin/AdminDashboard'));
const AdminFirstAccess = lazyRetry(() => import('@/pages/admin/AdminAccess').then((m) => ({ default: m.AdminFirstAccess })));
const AdminAcceptInvite = lazyRetry(() => import('@/pages/admin/AdminAccess').then((m) => ({ default: m.AdminAcceptInvite })));
const AdminCouriers = lazyRetry(() => import('@/pages/admin/AdminPeople').then((m) => ({ default: m.AdminCouriers })));
const AdminMerchants = lazyRetry(() => import('@/pages/admin/AdminPeople').then((m) => ({ default: m.AdminMerchants })));
const AdminDeliveries = lazyRetry(() => import('@/pages/admin/AdminOps').then((m) => ({ default: m.AdminDeliveries })));
const AdminFinance = lazyRetry(() => import('@/pages/admin/AdminOps').then((m) => ({ default: m.AdminFinance })));
const AdminBroadcast = lazyRetry(() => import('@/pages/admin/AdminBroadcast').then((m) => ({ default: m.AdminBroadcast })));
const AdminSupport = lazyRetry(() => import('@/pages/admin/AdminSupport').then((m) => ({ default: m.AdminSupport })));
const AdminRelease = lazyRetry(() => import('@/pages/admin/AdminRelease').then((m) => ({ default: m.AdminRelease })));
const AdminPricing = lazyRetry(() => import('@/pages/admin/AdminSystem').then((m) => ({ default: m.AdminPricing })));
const AdminSettings = lazyRetry(() => import('@/pages/admin/AdminSystem').then((m) => ({ default: m.AdminSettings })));
const AdminDynamics = lazyRetry(() => import('@/pages/admin/AdminSystem').then((m) => ({ default: m.AdminDynamics })));
const AdminChallenges = lazyRetry(() => import('@/pages/admin/AdminChallenges').then((m) => ({ default: m.AdminChallenges })));
const AdminMonetization = lazyRetry(() => import('@/pages/admin/AdminMonetization'));
const AdminPlans = lazyRetry(() => import('@/pages/admin/AdminPlans'));
const AdminTeam = lazyRetry(() => import('@/pages/admin/AdminSystem').then((m) => ({ default: m.AdminTeam })));
const AdminAudit = lazyRetry(() => import('@/pages/admin/AdminSystem').then((m) => ({ default: m.AdminAudit })));
const RequirePerm = lazyRetry(() => import('@/pages/admin/AdminLayout').then((m) => ({ default: m.RequirePerm })));
const RequireSuperAdmin = lazyRetry(() => import('@/pages/admin/AdminLayout').then((m) => ({ default: m.RequireSuperAdmin })));

const PUBLIC_WITHOUT_BACKEND = ['/', '/termos', '/privacidade', '/excluir-conta'];

function AppRoutes() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  useEffect(() => { applyRouteMeta(pathname); }, [pathname]);
  // Veio do toque num push (?notif=<id>): marca como lida e limpa o parâmetro.
  useEffect(() => {
    const params = new URLSearchParams(search);
    const notif = params.get('notif');
    if (!notif) return;
    apiPost('/notifications/read-all', { ids: [notif] }).catch(() => undefined);
    params.delete('notif');
    const rest = params.toString();
    navigate(pathname + (rest ? `?${rest}` : ''), { replace: true });
  }, [search, pathname, navigate]);
  if (!isConfigured && !PUBLIC_WITHOUT_BACKEND.includes(pathname)) return <ConfigMissing />;
  return (
    <>
    <CourierTrackingMount />
    <ErrorBoundary resetKey={pathname}>
    <Suspense fallback={<FullScreenLoader />}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/app" element={<Splash />} />
        <Route path="/boas-vindas" element={<Welcome />} />
        <Route path="/entrar" element={<Login />} />
        <Route path="/recuperar-senha" element={<ForgotPassword />} />
        <Route path="/nova-senha" element={<ResetPassword />} />
        <Route path="/confirmar-email" element={<ConfirmEmail />} />
        <Route path="/cadastro/lojista" element={<MerchantSignup />} />
        <Route path="/cadastro/entregador" element={<CourierSignup />} />
        <Route path="/cadastro/concluido" element={<CheckEmail />} />
        <Route path="/termos" element={<Terms />} />
        {/* Documentação da integração: privada, só lojista e Admin logados. */}
        <Route element={<RequireRoles roles={['merchant', 'admin']} />}>
          <Route path="/docs" element={<IntegrationDocs />} />
        </Route>
        <Route path="/privacidade" element={<Privacy />} />
        <Route path="/excluir-conta" element={<DeleteAccount />} />

        <Route element={<RequireRole role="merchant" />}>
          <Route element={<MerchantShell />}>
          <Route path="/lojista" element={<MerchantHome />} />
          <Route path="/lojista/entregadores" element={<MerchantCouriers />} />
          <Route path="/lojista/entregas" element={<MerchantDeliveries />} />
          <Route path="/lojista/entregas/:id" element={<DeliveryTracking />} />
          <Route path="/lojista/financeiro" element={<MerchantFinance />} />
          <Route path="/lojista/perfil" element={<MerchantProfile />} />
          <Route path="/lojista/integracao" element={<MerchantIntegration />} />
          <Route path="/lojista/notificacoes" element={<Notifications />} />
          <Route path="/lojista/ocorrencias" element={<Occurrences role="merchant" />} />
          <Route path="/lojista/suporte" element={<SupportChat />} />
          <Route path="/lojista/comunidade" element={<Community role="merchant" />} />
          </Route>
        </Route>

        <Route element={<RequireRole role="courier" />}>
          <Route path="/entregador" element={<CourierHome />} />
          <Route path="/entregador/cadastro" element={<CourierOnboarding />} />
          <Route path="/entregador/entrega/:id" element={<CourierDelivery />} />
          <Route path="/entregador/entregas" element={<CourierDeliveries />} />
          <Route path="/entregador/ganhos" element={<CourierEarnings />} />
          <Route path="/entregador/perfil" element={<CourierProfile />} />
          <Route path="/entregador/assinatura" element={<CourierSubscription />} />
          <Route path="/entregador/notificacoes" element={<Notifications />} />
          <Route path="/entregador/ocorrencias" element={<Occurrences role="courier" />} />
          <Route path="/entregador/suporte" element={<SupportChat />} />
          <Route path="/entregador/comunidade" element={<Community role="courier" />} />
        </Route>
        <Route path="/admin/primeiro-acesso" element={<AdminFirstAccess />} />
        <Route path="/admin/convite/:token" element={<AdminAcceptInvite />} />
        <Route element={<RequireRole role="admin" />}>
          <Route element={<AdminLayout />}>
            <Route path="/admin" element={<RequirePerm perm="dashboard"><AdminDashboard /></RequirePerm>} />
            <Route path="/admin/motoboys" element={<RequirePerm perm="couriers"><AdminCouriers /></RequirePerm>} />
            <Route path="/admin/pix" element={<RequirePerm perm="couriers"><AdminPixRequests /></RequirePerm>} />
            <Route path="/admin/lojistas" element={<RequirePerm perm="merchants"><AdminMerchants /></RequirePerm>} />
            <Route path="/admin/entregas" element={<RequirePerm perm="deliveries"><AdminDeliveries /></RequirePerm>} />
            <Route path="/admin/ocorrencias" element={<RequirePerm perm="deliveries"><Occurrences role="admin" /></RequirePerm>} />
            <Route path="/admin/financeiro" element={<RequirePerm perm="finance"><AdminFinance /></RequirePerm>} />
            <Route path="/admin/avisos" element={<RequirePerm perm="broadcast"><AdminBroadcast /></RequirePerm>} />
            <Route path="/admin/suporte" element={<RequirePerm perm="support"><AdminSupport /></RequirePerm>} />
            <Route path="/admin/comunidade" element={<RequirePerm perm="broadcast"><AdminCommunity /></RequirePerm>} />
            <Route path="/admin/tarifas" element={<RequirePerm perm="pricing"><AdminPricing /></RequirePerm>} />
            <Route path="/admin/configuracoes" element={<RequirePerm perm="settings"><AdminSettings /></RequirePerm>} />
            <Route path="/admin/equipe" element={<RequirePerm perm="team"><AdminTeam /></RequirePerm>} />
            <Route path="/admin/auditoria" element={<RequirePerm perm="audit"><AdminAudit /></RequirePerm>} />
            <Route path="/admin/atualizacoes" element={<Navigate to="/admin/versao" replace />} />
            <Route path="/admin/versao" element={<RequireSuperAdmin><AdminRelease /></RequireSuperAdmin>} />
            <Route path="/admin/dinamica" element={<RequireSuperAdmin><AdminDynamics /></RequireSuperAdmin>} />
            <Route path="/admin/desafios" element={<RequireSuperAdmin><AdminChallenges /></RequireSuperAdmin>} />
            <Route path="/admin/monetizacao" element={<RequireSuperAdmin><AdminMonetization /></RequireSuperAdmin>} />
            <Route path="/admin/planos" element={<RequireSuperAdmin><AdminPlans /></RequireSuperAdmin>} />
          </Route>
        </Route>
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Suspense>
    </ErrorBoundary>
    </>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <ErrorBoundary>
      <AuthProvider>
          <OfflineBanner />
          <UpdateToast />
          <AppRoutes />

          <InstallPrompt legacy />
          <SignupInstallGate />
          <PushPromptOnce />
      </AuthProvider>
      </ErrorBoundary>
    </BrowserRouter>
  );
}
