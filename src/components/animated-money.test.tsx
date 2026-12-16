import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AnimatedMoney, AnimatedNumber, countUpValue, easeOutCubic, EyeToggle,
  HIDDEN_MONEY, useCountUp, useHiddenValues,
} from './animated-money';

const realRaf = window.requestAnimationFrame;
const realCancel = window.cancelAnimationFrame;

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  } as MediaQueryList));
});

afterEach(() => {
  vi.restoreAllMocks();
  window.requestAnimationFrame = realRaf;
  window.cancelAnimationFrame = realCancel;
});

/** rAF manual: cada frame avança o relógio em passos controlados. */
function fakeRaf(stepMs = 100) {
  let now = 0;
  const queue: FrameRequestCallback[] = [];
  window.requestAnimationFrame = (cb: FrameRequestCallback) => { queue.push(cb); return queue.length; };
  window.cancelAnimationFrame = () => undefined;
  return {
    run(frames: number) {
      for (let i = 0; i < frames; i++) {
        now += stepMs;
        const cbs = queue.splice(0);
        act(() => { cbs.forEach((cb) => cb(now)); });
      }
    },
  };
}

describe('contagem animada', () => {
  it('easing começa em 0, termina em 1 e desacelera', () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5);
    expect(countUpValue(0, 1000, 0)).toBe(0);
    expect(countUpValue(0, 1000, 1)).toBe(1000);
    expect(countUpValue(500, 1000, 1)).toBe(1000);
  });

  it('conta do zero até o valor final e para nele', () => {
    const raf = fakeRaf(100);
    const { result } = renderHook(() => useCountUp(1000, 800));
    expect(result.current).toBe(0);
    raf.run(4); // metade do tempo: já passou da metade do valor (easing)
    expect(result.current).toBeGreaterThan(500);
    expect(result.current).toBeLessThan(1000);
    raf.run(10);
    expect(result.current).toBe(1000);
  });

  it('valor novo reanima até o novo final (troca de período)', () => {
    const raf = fakeRaf(100);
    const { result, rerender } = renderHook(({ v }) => useCountUp(v, 800), { initialProps: { v: 1000 } });
    raf.run(12);
    expect(result.current).toBe(1000);
    rerender({ v: 250 });
    raf.run(12);
    expect(result.current).toBe(250);
  });

  it('prefers-reduced-motion mostra o valor final direto', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: true, media: query, onchange: null,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
      addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    } as MediaQueryList));
    const { result } = renderHook(() => useCountUp(1234, 800));
    expect(result.current).toBe(1234);
  });

  it('AnimatedMoney formata em R$ e AnimatedNumber conta inteiros', () => {
    const raf = fakeRaf(200);
    render(<><AnimatedMoney cents={1780} /><AnimatedNumber value={42} /></>);
    raf.run(10);
    expect(screen.getByText(/R\$\s?17,80/)).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
  });
});

describe('ocultar/exibir valores', () => {
  it('AnimatedMoney oculto mostra •••• sem vazar o valor', () => {
    render(<AnimatedMoney cents={1780} hidden />);
    expect(screen.getByText(HIDDEN_MONEY)).toBeTruthy();
    expect(screen.queryByText(/17,80/)).toBeNull();
  });

  it('preferência é lembrada no aparelho', () => {
    const first = renderHook(() => useHiddenValues('go-teste-hidden'));
    expect(first.result.current.hidden).toBe(false);
    act(() => first.result.current.toggleHidden());
    expect(first.result.current.hidden).toBe(true);
    expect(localStorage.getItem('go-teste-hidden')).toBe('1');
    const second = renderHook(() => useHiddenValues('go-teste-hidden'));
    expect(second.result.current.hidden).toBe(true);
    act(() => second.result.current.toggleHidden());
    expect(localStorage.getItem('go-teste-hidden')).toBe('0');
  });

  it('olhinho alterna e anuncia o estado', () => {
    const onToggle = vi.fn();
    const { rerender } = render(<EyeToggle hidden={false} onToggle={onToggle} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar valores' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    rerender(<EyeToggle hidden onToggle={onToggle} />);
    const btn = screen.getByRole('button', { name: 'Mostrar valores' });
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(btn.className).toContain('min-h-[44px]');
  });
});
