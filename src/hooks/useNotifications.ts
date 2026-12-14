import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { rpc } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';

export interface AppNotification { id: string; type: string; title: string; body: string; data: Record<string, string>; read_at: string | null; created_at: string }

export function useNotifications(onNew?: (n: AppNotification) => void) {
  const { profile } = useAuth();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!profile) return;
    const { data } = await supabase.from('notifications').select('*').order('created_at', { ascending: false }).limit(60);
    setItems((data as AppNotification[]) ?? []);
    setLoading(false);
  }, [profile]);

  useEffect(() => {
    if (!profile) return;
    load();
    const ch = supabase.channel(`notif:${profile.id}:${crypto.randomUUID()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${profile.id}` }, (p) => {
        const n = p.new as AppNotification;
        setItems((prev) => [n, ...prev]);
        onNew?.(n);
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id, load]);

  const markAllRead = async () => {
    await rpc('mark_notifications_read', { p_ids: null });
    setItems((prev) => prev.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() })));
  };

  return { items, loading, unread: items.filter((n) => !n.read_at).length, markAllRead, reload: load };
}
