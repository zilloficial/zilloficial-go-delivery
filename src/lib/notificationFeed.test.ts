import { describe, expect, it } from 'vitest';
import {
  clampSwipe, mergeNotificationPage, swipeSnap, SWIPE_DELETE_WIDTH, unreadAfterDelete,
} from './notificationFeed';

const item = (id: string, read = false) => ({ id, read_at: read ? '2026-12-15T00:00:00Z' : null });

describe('rolagem contínua de notificações', () => {
  it('próxima leva entra sem duplicar o que o tempo real já trouxe', () => {
    const current = [item('3'), item('2')];
    const page = [item('2'), item('1')];
    expect(mergeNotificationPage(current, page).map((n) => n.id)).toEqual(['3', '2', '1']);
  });
});

describe('deslizar para excluir', () => {
  it('botão escondido: linha fechada não desloca, deslizar pouco volta', () => {
    expect(clampSwipe(30)).toBe(0);
    expect(swipeSnap(-20)).toBe(0);
  });
  it('deslizar um pouco além do limite abre o Excluir e trava na largura dele', () => {
    expect(swipeSnap(-41)).toBe(-SWIPE_DELETE_WIDTH);
    expect(clampSwipe(-300)).toBe(-SWIPE_DELETE_WIDTH);
  });
  it('badge só cai ao excluir não lida', () => {
    expect(unreadAfterDelete(3, item('1'))).toBe(2);
    expect(unreadAfterDelete(3, item('1', true))).toBe(3);
    expect(unreadAfterDelete(0, item('1'))).toBe(0);
  });
});
