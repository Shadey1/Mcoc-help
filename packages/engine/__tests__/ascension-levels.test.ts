import { describe, expect, it } from 'vitest';
import {
  calculateBHR,
  computeCeilings,
  effectiveRank,
  enumerateMoves,
  nextAscension,
  optimise,
  type Champion,
  type ChampionState,
} from '../src/index.js';

const champion: Champion = {
  id: 'test',
  name: 'Test',
  class: 'Tech',
  ascendable: true,
  prestige: { rank5: { '0': 30000, '200': 40000 } },
  sigCurve: null,
  tags: [],
  portraitUrl: null,
  sevenStarReleased: true,
};
const lookup = new Map([[champion.id, champion]]);
const at = (ascension: ChampionState['ascension']): ChampionState => ({
  championId: 'test',
  rank: 5,
  sig: 200,
  ascension,
  stateConfirmed: true,
  addedVia: 'manual',
});

describe('ascension levels A3 and A4', () => {
  it('steps one level at a time and stops at A4', () => {
    expect(nextAscension('A2')).toBe('A3');
    expect(nextAscension('A4')).toBeNull();
    expect(enumerateMoves([at('A2')], lookup)).toEqual([
      { kind: 'ascend', championId: 'test', fromAscension: 'A2', toAscension: 'A3' },
    ]);
    expect(enumerateMoves([at('A4')], lookup)).toEqual([]);
  });

  it('labels the A3 and A4 material costs', () => {
    const label = (s: ChampionState) => optimise([s], lookup)[0]!.costGates[0]!.label;
    expect(label(at('A2'))).toContain('200 T3 Dust, 20 class tokens');
    expect(label(at('A3'))).toContain('500 T3 Dust, 30 class tokens');
  });

  it('has no headroom left at A4, and some at A2', () => {
    expect(computeCeilings([at('A4')], lookup)[0]!.headroomBHR).toBe(0);
    expect(computeCeilings([at('A2')], lookup)[0]!.headroomBHR).toBeGreaterThan(0);
  });

  it('extends the war ladder: R5 A4 ties R6 A2', () => {
    expect(effectiveRank(5, 'A4')).toBe(effectiveRank(6, 'A2'));
    expect(effectiveRank(6, 'A4')).toBeGreaterThan(effectiveRank(6, 'A3'));
  });
});

describe('in-game ratings captured 2026-12-22', () => {
  const real = (id: string, rank5: { '0': number; '200': number }): Champion => ({
    ...champion,
    id,
    prestige: { rank5 },
  });

  it.each([
    ['A3', 51140],
    ['A4', 55230],
  ] as const)('High Evolutionary R5 sig 200 %s = %i, within one display step', (asc, inGame) => {
    const predicted = calculateBHR(real('high-evolutionary', { '0': 30000, '200': 40600 }), {
      ...at(asc),
      championId: 'high-evolutionary',
    });
    expect(Math.abs(predicted - inGame)).toBeLessThanOrEqual(10);
  });

  it('Doctor Doom (Doomsday) R4 sig 0 A1 = 26,970', () => {
    const predicted = calculateBHR(real('doctor-doom-doomsday', { '0': 29620, '200': 40180 }), {
      ...at('A1'),
      championId: 'doctor-doom-doomsday',
      rank: 4,
      sig: 0,
    });
    expect(predicted).toBe(26970);
  });
});
