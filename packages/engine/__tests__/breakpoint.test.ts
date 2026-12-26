import { describe, expect, it } from 'vitest';
import { bhrOverrideKey, type BHROverrideMap } from '../src/bhr.js';
import { computeBreakpoints, type Breakpoint } from '../src/breakpoint.js';
import type { Ascension, Champion, ChampionState, Rank } from '../src/types.js';

// Hercules' seed values as of 2026-12-09, inlined so a data refresh can't move
// these expectations. No R4 anchors: R3/R4 are scaled from R5.
const HERCULES: Champion = {
  id: 'hercules',
  name: 'Hercules',
  class: 'Cosmic',
  ascendable: true,
  prestige: {
    rank5: {
      '0': 29590,
      '20': 31860,
      '40': 33110,
      '60': 34150,
      '80': 35070,
      '100': 35920,
      '120': 36720,
      '140': 37470,
      '160': 38180,
      '180': 38860,
      '200': 39520,
    },
  },
  sigCurve: null,
  tags: [],
  portraitUrl: null,
  sevenStarReleased: true,
};

function stateOf(
  championId: string,
  rank: Rank,
  sig: number,
  ascension: Ascension,
): ChampionState {
  return { championId, rank, sig, ascension, stateConfirmed: true, addedVia: 'manual' };
}

/** Hercules plus `fillers` champions that all sit at exactly `cutoff`. */
function breakpointFor(
  cutoff: number,
  rank: Rank,
  sig: number,
  ascension: Ascension,
  {
    champion = HERCULES,
    fillers = 30,
    overrides,
  }: { champion?: Champion; fillers?: number; overrides?: BHROverrideMap } = {},
): Breakpoint {
  const lookup = new Map([[champion.id, champion]]);
  const roster: ChampionState[] = [];
  for (let i = 0; i < fillers; i++) {
    const id = `filler-${i}`;
    lookup.set(id, {
      ...HERCULES,
      id,
      name: id,
      ascendable: false,
      prestige: { rank5: { '0': cutoff, '200': cutoff } },
    });
    roster.push(stateOf(id, 5, 200, 'A0'));
  }
  roster.push(stateOf(champion.id, rank, sig, ascension));
  return computeBreakpoints(roster, lookup, overrides).get(champion.id)!;
}

/** Compact "R5 A2 46090 +103" form of each route, in order. */
function routesOf(result: Breakpoint): string[] {
  if (result.kind !== 'routes') throw new Error(`Expected routes, got ${result.kind}`);
  return result.routes.map(
    (r) => `R${r.rank} ${r.ascension} ${r.bhr} +${Math.round(r.gain)}`,
  );
}

const NOT_ASCENDABLE: Champion = { ...HERCULES, ascendable: false };

describe('computeBreakpoints', () => {
  it.each([
    [38000, ['R5 A1 42680 +156', 'R4 A2 38860 +29']],
    [39000, ['R5 A1 42680 +123', 'R4 A3 41970 +99']],
    [43000, ['R5 A2 46090 +103', 'R4 A4 45330 +78']],
    // R4 A4 is exactly 45,330: a tie doesn't break in.
    [45330, ['R5 A2 46090 +25']],
  ])('routes from R4 sig 200 A1 at cutoff %i', (cutoff, expected) => {
    expect(routesOf(breakpointFor(cutoff, 4, 200, 'A1'))).toEqual(expected);
  });

  it('is never when the ceiling falls short', () => {
    expect(breakpointFor(53800, 4, 200, 'A1')).toEqual({ kind: 'never' });
  });

  it('orders by total steps, across three ranks', () => {
    expect(routesOf(breakpointFor(36000, 3, 200, 'A0'))).toEqual([
      'R5 A0 39520 +117',
      'R4 A2 38860 +95',
      'R3 A4 37140 +38',
    ]);
  });

  it('drops a higher rank that needs no less ascension', () => {
    // R4 A1 (35,980) already gets in, so R5 A1 is pointless; R5 A0 is not.
    expect(routesOf(breakpointFor(35000, 4, 200, 'A0'))).toEqual([
      'R5 A0 39520 +151',
      'R4 A1 35980 +33',
    ]);
    // From A1 both ranks would get in at A2, so only R4 is left.
    const overrides = new Map([[bhrOverrideKey('hercules', 5, 200, 'A1'), 37000]]);
    expect(routesOf(breakpointFor(38000, 4, 200, 'A1', { overrides }))).toEqual([
      'R4 A2 38860 +29',
    ]);
  });

  it('finds the lowest sig at R5 and max ascension when no route exists', () => {
    const result = breakpointFor(43000, 4, 0, 'A1');
    expect(result).toMatchObject({
      kind: 'needs-sig',
      target: { rank: 5, ascension: 'A4', sig: 18, steps: 4 },
    });
    // Sig 17 must not be enough: started there, it still asks for 18.
    expect(breakpointFor(43000, 4, 17, 'A1')).toEqual(result);
    expect(breakpointFor(43000, 4, 18, 'A1').kind).toBe('routes');
  });

  it('keeps a non-ascendable champion at its current ascension', () => {
    const options = { champion: NOT_ASCENDABLE };
    expect(routesOf(breakpointFor(36000, 4, 200, 'A0', options))).toEqual([
      'R5 A0 39520 +117',
    ]);
    expect(breakpointFor(43000, 4, 200, 'A0', options)).toEqual({ kind: 'never' });
  });

  it('puts everyone in the top 30 when the roster is under 30', () => {
    expect(breakpointFor(53800, 3, 0, 'A0', { fillers: 28 })).toEqual({
      kind: 'in-top-30',
    });
  });

  it('reports a champion already above the cutoff as in the top 30', () => {
    expect(breakpointFor(35000, 4, 200, 'A1')).toEqual({ kind: 'in-top-30' });
  });

  it('honours a pinned override on a target state', () => {
    // Pinned below the cutoff, R5 A2 no longer gets in, so R5 needs A3.
    const overrides = new Map([[bhrOverrideKey('hercules', 5, 200, 'A2'), 42900]]);
    expect(routesOf(breakpointFor(43000, 4, 200, 'A1', { overrides }))).toEqual([
      'R5 A3 49780 +226',
      'R4 A4 45330 +78',
    ]);
  });

  it('honours pinned overrides in the cutoff', () => {
    const overrides = new Map(
      Array.from({ length: 30 }, (_, i): [string, number] => [
        bhrOverrideKey(`filler-${i}`, 5, 200, 'A0'),
        45330,
      ]),
    );
    expect(routesOf(breakpointFor(43000, 4, 200, 'A1', { overrides }))).toEqual([
      'R5 A2 46090 +25',
    ]);
  });
});
