import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  apiGet, apiPost, clearTokens, getRefreshToken, hasSession, isConfigured, onAuthChange, setTokens, type TokenPair,
} from '@/lib/api';

export type Role = 'merchant' | 'courier' | 'admin';
export interface Profile {
  id: string; role: Role; full_name: string; cpf: string | null; phone: string | null; email: string | null;
  birth_date: string | null; avatar_path: string | null; blocked_at?: string | null; blocked_reason?: string | null;
}
export interface SessionUser { id: string; email: string | null }
export interface Session { user: SessionUser }

interface AuthResponse extends TokenPair {
  user?: { id: string; email?: string | null };
  two_factor_required?: boolean;
  challenge_token?: string;
  email_confirmation_required?: boolean;
}

interface AuthState {
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  /** '2fa' = senha certa, falta o código do autenticador. */
  signIn: (email: string, password: string) => Promise<'ok' | '2fa'>;
  signIn2fa: (code: string) => Promise<void>;
  signUp: (email: string, password: string, metadata: Record<string, unknown>) => Promise<'ok' | 'confirm'>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  /** Adota tokens já emitidos pela API (primeiro acesso / convite da equipe). */
  signInWithTokens: (tokens: TokenPair & { user?: { id: string; email?: string | null } }) => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  const loadProfile = useCallback(async (): Promise<Profile | null> => {
    if (!hasSession()) { setProfile(null); setSession(null); return null; }
    try {
      const data = await apiGet<Profile | { profile: Profile }>('/me');
      const p = (data as { profile?: Profile }).profile ?? (data as { user?: Profile }).user ?? (data as Profile);
      setProfile(p);
      setSession({ user: { id: p.id, email: p.email } });
      return p;
    } catch {
      // 401 já tentou refresh dentro do cliente e limpou os tokens;
      // erro de rede mantém os tokens para tentar de novo depois.
      if (!hasSession()) { setProfile(null); setSession(null); }
      return null;
    }
  }, []);

  useEffect(() => {
    if (!isConfigured) { setLoading(false); return; }
    let alive = true;
    loadProfile().finally(() => { if (alive) setLoading(false); });
    // sessão removida (logout/refresh recusado) derruba o estado na hora
    const off = onAuthChange((active) => {
      if (!active) { setSession(null); setProfile(null); }
    });
    return () => { alive = false; off(); };
  }, [loadProfile]);

  const adoptTokens = async (res: AuthResponse) => {
    setTokens(res);
    if (res.user) setSession({ user: { id: res.user.id, email: res.user.email ?? null } });
    await loadProfile();
  };

  const [challenge, setChallenge] = useState<string | null>(null);
  const signIn = async (email: string, password: string): Promise<'ok' | '2fa'> => {
    // o servidor limita tentativas de login (too_many_requests)
    const res = await apiPost<AuthResponse>('/auth/login', { email: email.trim().toLowerCase(), password }, { auth: false });
    if (res.two_factor_required && res.challenge_token) {
      setChallenge(res.challenge_token);
      return '2fa';
    }
    await adoptTokens(res);
    return 'ok';
  };

  const signIn2fa = async (code: string) => {
    if (!challenge) throw new Error('Sessão de login expirada. Entre novamente.');
    const res = await apiPost<AuthResponse>('/auth/login/2fa',
      { challenge_token: challenge, code: code.trim() }, { auth: false });
    setChallenge(null);
    await adoptTokens(res);
  };

  const signUp = async (email: string, password: string, metadata: Record<string, unknown>): Promise<'ok' | 'confirm'> => {
    // Com SMTP + confirmação ligada, o cadastro volta sem tokens e o
    // usuário confirma pelo link do e-mail antes de entrar.
    const res = await apiPost<AuthResponse>('/auth/signup', { email: email.trim().toLowerCase(), password, metadata }, { auth: false });
    if (res.email_confirmation_required) return 'confirm';
    await adoptTokens(res);
    return 'ok';
  };

  const signOut = async () => {
    // Sair é a única forma de deslogar: revoga o refresh no servidor
    // (antes o token nem era enviado e a sessão seguia viva lá) e
    // limpa o aparelho. auth:false para um 401 não disparar refresh.
    try {
      await apiPost('/auth/logout', { refresh_token: getRefreshToken() ?? undefined }, { auth: false });
    } catch { /* sair localmente mesmo se o servidor falhar */ }
    clearTokens();
    setSession(null);
    setProfile(null);
  };

  return (
    <Ctx.Provider value={{
      session, profile, loading, signIn, signIn2fa, signUp, signOut,
      refreshProfile: async () => { await loadProfile(); },
      signInWithTokens: adoptTokens,
    }}>
      {children}
    </Ctx.Provider>
  );
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth fora do AuthProvider');
  return c;
}

export function homeFor(role: Role | undefined) {
  return role === 'courier' ? '/entregador' : role === 'merchant' ? '/lojista' : role === 'admin' ? '/admin' : '/boas-vindas';
}
