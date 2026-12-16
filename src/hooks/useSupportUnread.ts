import { useCallback, useEffect, useState } from 'react';
import { apiGet, subscribeEvents } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';

/** Badge do chat de suporte: mensagens do plantão ainda não lidas. */
export function useSupportUnread(): number {
  const { profile } = useAuth();
  const [unread, setUnread] = useState(0);
  const load = useCallback(() => {
    if (!profile || (profile.role !== 'merchant' && profile.role !== 'courier')) return;
    apiGet<{ unread: number }>('/support/unread')
      .then((r) => setUnread(r.unread ?? 0))
      .catch(() => undefined);
  }, [profile]);
  useEffect(() => {
    load();
    const off = subscribeEvents((event) => {
      if (event.type === 'support.message' || event.type === 'notification.created') load();
    });
    const t = setInterval(load, 60_000);
    return () => { off(); clearInterval(t); };
  }, [load]);
  return unread;
}
