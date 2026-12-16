import { describe, expect, it } from 'vitest';
import {
  distanceToRoute, fetchNavRoute, instructionForStep, nextInstruction,
  parseOsrmRoute, shouldRecalculate, type NavRoute,
} from './navigation';

// Resposta OSRM reduzida (formato real do router.project-osrm.org, Sorriso/MT)
const OSRM = {
  code: 'Ok',
  routes: [{
    distance: 893.8, duration: 98.7,
    geometry: { type: 'LineString', coordinates: [[-55.721783, -12.545431], [-55.722531, -12.544966], [-55.720676, -12.542008], [-55.7100, -12.5400]] },
    legs: [{
      steps: [
        { name: 'Avenida Natalino João Brescansin', distance: 96.2, duration: 13.9, maneuver: { type: 'depart', modifier: 'right', location: [-55.721783, -12.545431] } },
        { name: 'Rua Mato Grosso', distance: 386.6, duration: 57.8, maneuver: { type: 'turn', modifier: 'right', location: [-55.722531, -12.544966] } },
        { name: 'Avenida Brasil', distance: 411, duration: 27, maneuver: { type: 'turn', modifier: 'left', location: [-55.720676, -12.542008] } },
        { name: '', distance: 0, duration: 0, maneuver: { type: 'arrive', location: [-55.7100, -12.5400] } },
      ],
    }],
  }],
};

describe('instruções em português', () => {
  it('traduz manobras com nome da rua', () => {
    expect(instructionForStep({ name: 'Avenida Porto Alegre', maneuver: { type: 'turn', modifier: 'right' } }))
      .toBe('Vire à direita para Avenida Porto Alegre');
    expect(instructionForStep({ name: 'Rua Mato Grosso', maneuver: { type: 'turn', modifier: 'slight left' } }))
      .toBe('Vire à esquerda para Rua Mato Grosso');
    expect(instructionForStep({ name: 'Avenida Brasil', maneuver: { type: 'depart' } }))
      .toBe('Siga pela Avenida Brasil');
    expect(instructionForStep({ name: '', maneuver: { type: 'arrive' } }))
      .toBe('Você chegou ao destino');
    expect(instructionForStep({ name: 'Av. Tancredo Neves', maneuver: { type: 'roundabout', exit: 2 } }))
      .toBe('Na rotatória, pegue a 2ª saída para Av. Tancredo Neves');
    expect(instructionForStep({ maneuver: { type: 'turn', modifier: 'uturn' } })).toBe('Faça o retorno');
    expect(instructionForStep({ maneuver: { type: 'continue' } })).toBe('Continue em frente');
  });
});

describe('parse da rota OSRM', () => {
  it('extrai linha, distância, tempo e passos', () => {
    const route = parseOsrmRoute(OSRM)!;
    expect(route.distance_m).toBeCloseTo(893.8);
    expect(route.duration_s).toBeCloseTo(98.7);
    expect(route.path).toHaveLength(4);
    expect(route.path[0]).toEqual({ lat: -12.545431, lng: -55.721783 });
    expect(route.steps.map((s) => s.instruction)).toEqual([
      'Siga pela Avenida Natalino João Brescansin',
      'Vire à direita para Rua Mato Grosso',
      'Vire à esquerda para Avenida Brasil',
      'Você chegou ao destino',
    ]);
  });
  it('resposta sem rota vira null', () => {
    expect(parseOsrmRoute({ code: 'NoRoute', routes: [] })).toBeNull();
    expect(parseOsrmRoute(null)).toBeNull();
  });
  it('busca pede passos e geometria completa', async () => {
    let url = '';
    const fetchFn = (async (u: string) => {
      url = u;
      return { ok: true, json: async () => OSRM };
    }) as unknown as typeof fetch;
    const route = await fetchNavRoute({ lat: -12.5453, lng: -55.7217 }, { lat: -12.54, lng: -55.71 }, fetchFn);
    expect(url).toContain('/driving/-55.7217,-12.5453;-55.71,-12.54');
    expect(url).toContain('steps=true');
    expect(route?.steps.length).toBe(4);
  });
});

describe('próxima instrução e restante', () => {
  const route = parseOsrmRoute(OSRM)!;
  const dest = { lat: -12.54, lng: -55.71 };
  it('no início mostra a primeira manobra à frente', () => {
    const info = nextInstruction(route, { lat: -12.545431, lng: -55.721783 }, dest);
    expect(info.step?.instruction).toBe('Vire à direita para Rua Mato Grosso');
    expect(info.remaining_m).toBeGreaterThan(700);
    expect(info.arrived).toBe(false);
  });
  it('perto do destino marca chegada', () => {
    const info = nextInstruction(route, { lat: -12.5401, lng: -55.7101 }, dest);
    expect(info.arrived).toBe(true);
  });
  it('sem passos não inventa manobra', () => {
    const bare: NavRoute = { distance_m: 1000, duration_s: 120, path: [], steps: [] };
    const info = nextInstruction(bare, { lat: -12.55, lng: -55.72 }, dest);
    expect(info.step).toBeNull();
    expect(info.remaining_m).toBe(1000);
  });
});

describe('saiu da rota', () => {
  const path = [{ lat: -12.545, lng: -55.722 }, { lat: -12.545, lng: -55.712 }];
  it('sobre a linha a distância é ~0', () => {
    expect(distanceToRoute({ lat: -12.545, lng: -55.717 }, path)).toBeLessThan(2);
    expect(shouldRecalculate({ lat: -12.545, lng: -55.717 }, path)).toBe(false);
  });
  it('longe da linha recalcula', () => {
    // ~220 m ao norte da linha
    expect(distanceToRoute({ lat: -12.543, lng: -55.717 }, path)).toBeGreaterThan(150);
    expect(shouldRecalculate({ lat: -12.543, lng: -55.717 }, path)).toBe(true);
  });
});
