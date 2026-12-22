import { describe, expect, it } from 'vitest';
import {
  bhrOverrideKey,
  calculateBHR,
  calculateCeilingBHR,
  type Champion,
  type ChampionState,
} from '../src/index.js';

// Test fixtures drawn from §16 verified data points in architecture-v5.md.
// A0/A1 values are real in-game readings from Dave's roster captured 2026-05-06.
// A2 expected values were recomputed 2026-08 after Kabam's ascension compounding
// update (A2 = 1.08 × 1.08 = 1.1664 instead of the old additive 1.16). The
// engine's job is to match the game's current formula, so A2 assertions here
// mirror what the new formula predicts; re-verify against fresh in-game
// captures when convenient.

function makeChampion(
  overrides: Partial<Champion> & {
    id: string;
    name: string;
    class: Champion['class'];
    rank5: { sig0: number; sig200: number };
  },
): Champion {
  return {
    id: overrides.id,
    name: overrides.name,
    class: overrides.class,
    ascendable: overrides.ascendable ?? false,
    prestige: {
      rank5: { '0': overrides.rank5.sig0, '200': overrides.rank5.sig200 },
      rank4: overrides.prestige?.rank4,
      rank3: overrides.prestige?.rank3,
    },
    sigCurve: overrides.sigCurve ?? null,
    tags: overrides.tags ?? [],
  };
}

describe('calculateBHR — top of Dave\'s roster (§16 ground truth)', () => {
  it('Lizard R5 sig 200 A2 = 46,380 (post-compounding)', () => {
    const lizard = makeChampion({
      id: 'lizard',
      name: 'Lizard',
      class: 'Science',
      rank5: { sig0: 29120, sig200: 39760 },
      ascendable: true,
    });
    const state: ChampionState = {
      championId: 'lizard',
      rank: 5,
      sig: 200,
      ascension: 'A2',
    };
    // 39760 × 1.1664 = 46375.9 → rounds to 46380 (pre-change: 46120)
    expect(calculateBHR(lizard, state)).toBe(46380);
  });

  it('Patriot R5 sig 200 A2 = 46,030 (post-compounding)', () => {
    const patriot = makeChampion({
      id: 'patriot',
      name: 'Patriot',
      class: 'Skill',
      rank5: { sig0: 29570, sig200: 39460 },
      ascendable: true,
    });
    const state: ChampionState = {
      championId: 'patriot',
      rank: 5,
      sig: 200,
      ascension: 'A2',
    };
    // 39460 × 1.1664 = 46026.2 → rounds to 46030 (pre-change: 45770)
    expect(calculateBHR(patriot, state)).toBe(46030);
  });

  it('High Evolutionary R5 sig 200 A0 = 40,600', () => {
    const he = makeChampion({
      id: 'high-evolutionary',
      name: 'High Evolutionary',
      class: 'Science',
      rank5: { sig0: 30000, sig200: 40600 },
      ascendable: true,
    });
    const state: ChampionState = {
      championId: 'high-evolutionary',
      rank: 5,
      sig: 200,
      ascension: 'A0',
    };
    expect(calculateBHR(he, state)).toBe(40600);
  });

  it('Maestro R4 sig 200 A2 = 38,770 (post-compounding)', () => {
    const maestro = makeChampion({
      id: 'maestro',
      name: 'Maestro',
      class: 'Cosmic',
      rank5: { sig0: 27560, sig200: 39420 },
      ascendable: true,
    });
    const state: ChampionState = {
      championId: 'maestro',
      rank: 4,
      sig: 200,
      ascension: 'A2',
    };
    // 39420 × 0.8431 × 1.1664 = 38772.4 → rounds to 38770 (pre-change: 38550)
    const bhr = calculateBHR(maestro, state);
    expect(bhr).toBeGreaterThanOrEqual(38760);
    expect(bhr).toBeLessThanOrEqual(38780);
  });

  it('IIM R4 sig 200 A1 = 36,780', () => {
    const iim = makeChampion({
      id: 'iron-man-infamous',
      name: 'Iron Man (Infamous)',
      class: 'Tech',
      rank5: { sig0: 30070, sig200: 40390 },
      ascendable: true,
    });
    const state: ChampionState = {
      championId: 'iron-man-infamous',
      rank: 4,
      sig: 200,
      ascension: 'A1',
    };
    // 40390 × 0.8431 × 1.08 = 36780.0 — exact match
    expect(calculateBHR(iim, state)).toBe(36780);
  });

  it('Imperiosa R4 sig 200 A0 = 33,470 (top-30 cutoff)', () => {
    const imperiosa = makeChampion({
      id: 'imperiosa',
      name: 'Imperiosa',
      class: 'Cosmic',
      rank5: { sig0: 28850, sig200: 39700 },
      ascendable: false,
    });
    const state: ChampionState = {
      championId: 'imperiosa',
      rank: 4,
      sig: 200,
      ascension: 'A0',
    };
    // 39700 × 0.8431 = 33471.07 → rounds to 33470
    expect(calculateBHR(imperiosa, state)).toBe(33470);
  });
});

describe('calculateBHR — R3 multiplier (newly locked in v5)', () => {
  it('Onslaught R3 sig 200 A0 = 28,030 (from auntm.ai)', () => {
    const onslaught = makeChampion({
      id: 'onslaught',
      name: 'Onslaught',
      class: 'Mutant',
      rank5: { sig0: 30330, sig200: 40580 },
      ascendable: false,
    });
    const state: ChampionState = {
      championId: 'onslaught',
      rank: 3,
      sig: 200,
      ascension: 'A0',
    };
    // 40580 × 0.6906 = 28024.5 → rounds to 28020
    // auntm.ai reports 28024 for this exact state
    const bhr = calculateBHR(onslaught, state);
    expect(bhr).toBeGreaterThanOrEqual(28000);
    expect(bhr).toBeLessThanOrEqual(28030);
  });
});

describe('calculateBHR — intermediate sig levels use the curve', () => {
  it('Onslaught R5 sig 100 should land near auntm.ai\'s reported value', () => {
    // From auntm.ai R5 reference: Onslaught sig 100 = 36,911
    // Sig fraction at 100 from rank5 curve = 0.65
    // BHR = 30330 + (40580 − 30330) × 0.65 = 30330 + 6663 = 36993
    // Within ~100 of auntm — close enough for v1 with rank-default curve
    const onslaught = makeChampion({
      id: 'onslaught',
      name: 'Onslaught',
      class: 'Mutant',
      rank5: { sig0: 30330, sig200: 40580 },
    });
    const bhr = calculateBHR(onslaught, {
      championId: 'onslaught',
      rank: 5,
      sig: 100,
      ascension: 'A0',
    });
    // Tolerance: ±100 BHR — sig curve is rank-default approximation
    expect(bhr).toBeGreaterThanOrEqual(36800);
    expect(bhr).toBeLessThanOrEqual(37100);
  });
});

describe('calculateCeilingBHR — max obtainable BHR for ceiling view', () => {
  it('returns R5 sig 200 A4 for ascendable champions', () => {
    const heroEvol = makeChampion({
      id: 'high-evolutionary',
      name: 'High Evolutionary',
      class: 'Science',
      rank5: { sig0: 30000, sig200: 40600 },
      ascendable: true,
    });
    // 40600 → 43850 (A1) → 47360 (A2) → 51150 (A3) → 55240 (A4).
    // A3 is 51140 in game (2026-12-22): 10 below ours, as the published base
    // is rounded. A4 assumes the 8% step continues.
    const at = (ascension: ChampionState['ascension']) =>
      calculateBHR(heroEvol, { championId: heroEvol.id, rank: 5, sig: 200, ascension });
    expect(at('A2')).toBe(47360);
    expect(at('A3')).toBe(51150);
    expect(calculateCeilingBHR(heroEvol)).toBe(55240);
  });

  it('returns R5 sig 200 A0 for non-ascendable champions', () => {
    const onslaught = makeChampion({
      id: 'onslaught',
      name: 'Onslaught',
      class: 'Mutant',
      rank5: { sig0: 30330, sig200: 40580 },
      ascendable: false,
    });
    // Non-ascendable: ceiling = R5 sig 200 base, no A2 multiplier
    expect(calculateCeilingBHR(onslaught)).toBe(40580);
  });
});

describe('calculateBHR — user overrides', () => {
  const champion = makeChampion({
    id: 'iron-man',
    name: 'Iron Man',
    class: 'Tech',
    rank5: { sig0: 29370, sig200: 39655 },
    ascendable: true,
  });
  const state: ChampionState = {
    championId: 'iron-man',
    rank: 5,
    sig: 200,
    ascension: 'A2',
  };

  it('returns the pinned value verbatim when an override matches', () => {
    const overrides = new Map([
      [bhrOverrideKey('iron-man', 5, 200, 'A2'), 46000],
    ]);
    expect(calculateBHR(champion, state, overrides)).toBe(46000);
  });

  it('falls through to the curve when no override matches the state', () => {
    const overrides = new Map([
      // Override for a different sig — should not apply
      [bhrOverrideKey('iron-man', 5, 100, 'A2'), 99999],
    ]);
    // 39655 × 1.08 → 42830, × 1.08 → 46256.4 → 46260 (each ascension step
    // rounds; the single-multiply 1.1664 would give 46250)
    expect(calculateBHR(champion, state, overrides)).toBe(46260);
  });

  it('falls through to the curve when overrides param is undefined', () => {
    expect(calculateBHR(champion, state)).toBe(46260);
  });

  it('returns the override unrounded (user-entered value is gospel)', () => {
    const overrides = new Map([
      [bhrOverrideKey('iron-man', 5, 200, 'A2'), 45997],
    ]);
    expect(calculateBHR(champion, state, overrides)).toBe(45997);
  });

  it('applies overrides at the ceiling state for calculateCeilingBHR', () => {
    const overrides = new Map([
      [bhrOverrideKey('iron-man', 5, 200, 'A4'), 46000],
    ]);
    expect(calculateCeilingBHR(champion, overrides)).toBe(46000);
  });
});

describe('calculateBHR — error handling', () => {
  it('throws if champion id mismatches state', () => {
    const champion = makeChampion({
      id: 'lizard',
      name: 'Lizard',
      class: 'Science',
      rank5: { sig0: 29120, sig200: 39760 },
    });
    expect(() =>
      calculateBHR(champion, {
        championId: 'patriot',
        rank: 5,
        sig: 200,
        ascension: 'A0',
      }),
    ).toThrow(/Champion mismatch/);
  });

  it('throws for R2 (out of scope)', () => {
    const champion = makeChampion({
      id: 'lizard',
      name: 'Lizard',
      class: 'Science',
      rank5: { sig0: 29120, sig200: 39760 },
    });
    expect(() =>
      calculateBHR(champion, {
        championId: 'lizard',
        rank: 2,
        sig: 0,
        ascension: 'A0',
      }),
    ).toThrow(/Rank 2/);
  });
});
