import { useCallback, useEffect, useRef, useState } from 'react';
import { apiGet, apiPost, subscribeEvents, unwrapList } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';

export interface AppNotification { id: string; type: string; title: string; body: string; data: Record<string, string>; read_at: string | null; created_at: string }

export function useNotifications(onNew?: (n: AppNotification) => void) {
  const { profile } = useAuth();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const onNewRef = useRef(onNew);
  onNewRef.current = onNew;

  const load = useCallback(async () => {
    if (!profile) return;
    try {
      const data = await apiGet<unknown>('/notifications');
      setItems(unwrapList<AppNotification>(data, 'notifications'));
    } catch { /* mantém a lista anterior */ }
    setLoading(false);
  }, [profile]);

  useEffect(() => {
    if (!profile) return;
    load();
    return subscribeEvents((event) => {
      if (event.type !== 'notification.created') return;
      const n = ((event.data.notification ?? event.data) as unknown) as AppNotification;
      if (!n?.id) { load(); return; }
      setItems((prev) => (prev.some((x) => x.id === n.id) ? prev : [n, ...prev]));
      onNewRef.current?.(n);
    });
  }, [profile, load]);

  const markAllRead = async () => {
    await apiPost('/notifications/read-all');
    setItems((prev) => prev.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() })));
  };

  return { items, loading, unread: items.filter((n) => !n.read_at).length, markAllRead, reload: load };
}
