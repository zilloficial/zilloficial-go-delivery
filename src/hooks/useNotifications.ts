import { useCallback, useEffect, useRef, useState } from 'react';
import { apiDelete, apiGet, apiPost, subscribeEvents } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { mergeNotificationPage, unreadAfterDelete } from '@/lib/notificationFeed';

export interface AppNotification { id: string; type: string; title: string; body: string; data: Record<string, string>; read_at: string | null; created_at: string }

interface NotificationPage {
  notifications: AppNotification[];
  unread: number;
  has_more: boolean;
  next_cursor: { createdAt: string; id: string } | null;
}

const PAGE_SIZE = 20;

export function useNotifications(onNew?: (n: AppNotification) => void) {
  const { profile } = useAuth();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [unread, setUnread] = useState(0);
  const cursorRef = useRef<{ createdAt: string; id: string } | null>(null);
  const loadingMoreRef = useRef(false);
  const onNewRef = useRef(onNew);
  onNewRef.current = onNew;

  const load = useCallback(async () => {
    if (!profile) return;
    try {
      const data = await apiGet<NotificationPage>(`/notifications?limit=${PAGE_SIZE}`);
      setItems(data.notifications ?? []);
      setUnread(data.unread ?? 0);
      setHasMore(!!data.has_more);
      cursorRef.current = data.next_cursor ?? null;
    } catch { /* mantém a lista anterior */ }
    setLoading(false);
  }, [profile]);

  /** Rolagem contínua: próxima leva ao chegar perto do fim da lista. */
  const loadMore = useCallback(async () => {
    const cursor = cursorRef.current;
    if (!profile || !cursor || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const q = new URLSearchParams({
        limit: String(PAGE_SIZE),
        before_created_at: cursor.createdAt,
        before_id: cursor.id,
      });
      const data = await apiGet<NotificationPage>(`/notifications?${q}`);
      setItems((prev) => mergeNotificationPage(prev, data.notifications ?? []));
      setHasMore(!!data.has_more);
      cursorRef.current = data.next_cursor ?? null;
    } catch { /* tenta de novo na próxima rolagem */ }
    loadingMoreRef.current = false;
    setLoadingMore(false);
  }, [profile]);

  useEffect(() => {
    if (!profile) return;
    load();
    return subscribeEvents((event) => {
      if (event.type !== 'notification.created') return;
      const n = ((event.data.notification ?? event.data) as unknown) as AppNotification;
      if (!n?.id) { load(); return; }
      setItems((prev) => {
        if (prev.some((x) => x.id === n.id)) return prev;
        if (!n.read_at) setUnread((u) => u + 1);
        return [n, ...prev];
      });
      onNewRef.current?.(n);
    });
  }, [profile, load]);

  const markAllRead = async () => {
    await apiPost('/notifications/read-all');
    setItems((prev) => prev.map((n) => ({ ...n, read_at: n.read_at ?? new Date().toISOString() })));
    setUnread(0);
  };

  /** Tocou numa notificação: marca como lida na hora (otimista + servidor). */
  const markRead = useCallback((id: string) => {
    setItems((prev) => prev.map((n) => {
      if (n.id !== id || n.read_at) return n;
      setUnread((u) => Math.max(0, u - 1));
      return { ...n, read_at: new Date().toISOString() };
    }));
    apiPost('/notifications/read-all', { ids: [id] }).catch(() => undefined);
  }, []);

  /** Exclui só a própria: some na hora, badge acompanha, não volta. */
  const deleteOne = useCallback((id: string) => {
    setItems((prev) => {
      setUnread((u) => unreadAfterDelete(u, prev.find((n) => n.id === id)));
      return prev.filter((n) => n.id !== id);
    });
    apiDelete<{ unread: number }>(`/notifications/${id}`)
      .then((r) => { if (typeof r?.unread === 'number') setUnread(r.unread); })
      .catch(() => { void load(); });
  }, [load]);

  const clearAll = useCallback(async () => {
    setItems([]);
    setUnread(0);
    setHasMore(false);
    cursorRef.current = null;
    try {
      await apiDelete('/notifications');
    } catch { void load(); }
  }, [load]);

  return {
    items, loading, loadingMore, hasMore, unread,
    markAllRead, markRead, deleteOne, clearAll, loadMore, reload: load,
  };
}
