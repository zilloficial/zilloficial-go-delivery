import { useEffect, useState } from 'react';
import { apiGet } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';

export type AdminPerm = 'dashboard' | 'couriers' | 'merchants' | 'deliveries' | 'finance' | 'pricing' | 'broadcast' | 'settings' | 'audit' | 'team' | 'releases' | 'support';

export const PERM_LABEL: Record<AdminPerm, string> = {
  dashboard: 'Visão geral', couriers: 'Motoboys', merchants: 'Lojistas', deliveries: 'Entregas', finance: 'Financeiro',
  pricing: 'Tarifas', broadcast: 'Avisos', settings: 'Configurações',
  audit: 'Auditoria', team: 'Equipe', releases: 'Versão do app', support: 'Suporte',
};
export const ALL_PERMS = Object.keys(PERM_LABEL) as AdminPerm[];

export interface AdminInfo { is_superadmin: boolean; permissions: AdminPerm[]; active: boolean }

export function useAdmin() {
  const { profile } = useAuth();
  const [info, setInfo] = useState<AdminInfo | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!profile) return;
    apiGet<{ admin: AdminInfo | null }>('/admin/me')
      .then((r) => setInfo(r.admin ? { ...r.admin, permissions: (r.admin.permissions ?? []).filter((p) => ALL_PERMS.includes(p)) } : null))
      .catch(() => setInfo(null))
      .finally(() => setLoading(false));
  }, [profile]);
  const can = (p: AdminPerm) => !!info?.active && (info.is_superadmin || info.permissions.includes(p));
  return { info, loading, can };
}
