import type {
  AtomicMove,
  Champion,
  ChampionState,
  Rank,
  ScoredMove,
} from './types.js';
import { nextAscension } from './types.js';
import { calculateBHR, RANK_MULT, type BHROverrideMap } from './bhr.js';
import { top30Sum } from './prestige.js';
import { costGatesFor, statePersistenceNoteFor } from './costs.js';

/**
 * Enumerate every atomic move available from a roster.
 *
 * "Atomic" = a single rank-up, sig-up, or ascension step. The optimiser
 * never composes multi-step moves; the ceiling view answers compound-path
 * questions separately.
 *
 * Scope rules:
 * - Rank-up: R4→R5 only in v1 (R3 supported as input but no R3→R4 move yet)
 * - Sig-up: full jump to sig 200 (intermediate sig levels are too granular)
 * - Ascend: one level at a time up to A4, only for `ascendable: true` champions
 */
export function enumerateMoves(
  roster: ChampionState[],
  championLookup: Map<string, Champion>,
): AtomicMove[] {
  const moves: AtomicMove[] = [];

  for (const state of roster) {
    // v0.15.0: skip identity-only entries. The user hasn't confirmed actual
    // rank/sig/ascension for these — they're at the floor default — so any
    // atomic move we generate would be against placeholder data and probably
    // misleading. They still appear in the ceiling view; that's where the
    // long tail belongs.
    if (state.stateConfirmed === false) continue;

    const champion = championLookup.get(state.championId);
    if (!champion) continue;

    // Rank up: R4 → R5
    if (state.rank === 4 && RANK_MULT[5] !== undefined) {
      moves.push({
        kind: 'rank-up',
        championId: state.championId,
        fromRank: 4,
        toRank: 5,
      });
    }

    // Sig up: full jump to sig 200 (smaller increments deferred)
    if (state.sig < 200) {
      moves.push({
        kind: 'sig-up',
        championId: state.championId,
        fromSig: state.sig,
        toSig: 200,
      });
    }

    // Ascend: only for ascendable champions
    if (champion.ascendable) {
      const next = nextAscension(state.ascension);
      if (next) {
        moves.push({
          kind: 'ascend',
          championId: state.championId,
          fromAscension: state.ascension,
          toAscension: next,
        });
      }
    }
  }

  return moves;
}

/**
 * Apply a move to a roster, returning the new roster.
 * Pure function — does not mutate the input.
 */
export function applyMove(
  roster: ChampionState[],
  move: AtomicMove,
): ChampionState[] {
  return roster.map((state) => {
    if (state.championId !== move.championId) return state;

    switch (move.kind) {
      case 'rank-up':
        return { ...state, rank: move.toRank as Rank };
      case 'sig-up':
        return { ...state, sig: move.toSig };
      case 'ascend':
        return { ...state, ascension: move.toAscension };
    }
  });
}

/**
 * v5 deferral check: should this move be labelled "ascend first"?
 *
 * Rule (architecture-v5.md §8.3): if a champion is currently A0 and
 * ascendable, prefer ascending to ranking up. Not eliminated from the
 * recommendation list — just flagged so the user understands the
 * sequencing implication.
 */
function shouldDefer(
  move: AtomicMove,
  champion: Champion,
  state: ChampionState,
): 'ascend-first' | null {
  if (move.kind !== 'rank-up') return null;
  if (!champion.ascendable) return null;
  if (state.ascension !== 'A0') return null;
  return 'ascend-first';
}

/**
 * Score every available move by its impact on top-30 champion prestige,
 * attach cost gates and advisory flags, and return the top N (default 10).
 *
 * Algorithm:
 * 1. Compute current prestige and top-30 cutoff
 * 2. For each enumerated move, simulate, compute new prestige
 * 3. Score = new prestige − current prestige
 * 4. Attach cost gates per §20 and deferral / state-persistence flags
 * 5. Sort by score descending, return top N
 *
 * The deferral flag does NOT depress the score — the user might still want
 * to take a deferrable move (stale catalysts, no faith in pull luck, etc.).
 * The UI should surface deferrable moves separately or with clear labels.
 */
export function optimise(
  roster: ChampionState[],
  championLookup: Map<string, Champion>,
  topN = 10,
  overrides?: BHROverrideMap,
): ScoredMove[] {
  // Precise top-30 sum (not rounded prestige) so move scores don't lose
  // sub-integer differences in the round trip. See top30Sum() for the bug
  // this avoids.
  const currentSum = top30Sum(roster, championLookup, overrides);
  const moves = enumerateMoves(roster, championLookup);

  const scored: ScoredMove[] = moves.map((move) => {
    const champion = championLookup.get(move.championId);
    if (!champion) {
      throw new Error(`Champion not found in lookup: ${move.championId}`);
    }
    const stateBefore = roster.find((s) => s.championId === move.championId);
    if (!stateBefore) {
      throw new Error(`Roster state not found for: ${move.championId}`);
    }

    const beforeBHR = calculateBHR(champion, stateBefore, overrides);
    const newRoster = applyMove(roster, move);
    const stateAfter = newRoster.find((s) => s.championId === move.championId)!;
    // After-state may have an override too (e.g. user calibrated their R5 sig200 A2
    // ceiling for this champ — the rank-up move should reflect that).
    const afterBHR = calculateBHR(champion, stateAfter, overrides);

    const newSum = top30Sum(newRoster, championLookup, overrides);
    const top30Delta = (newSum - currentSum) / 30;

    return {
      move,
      championName: champion.name,
      championClass: champion.class,
      beforeBHR,
      afterBHR,
      top30Delta,
      costGates: costGatesFor(move, champion),
      deferRecommendation: shouldDefer(move, champion, stateBefore),
      statePersistenceNote: statePersistenceNoteFor(move, champion, stateBefore),
    };
  });

  // Sort by delta descending; ties broken by move kind preference (rank-up > ascend > sig-up)
  // and then by champion name for stable ordering
  return scored
    .sort((a, b) => {
      if (b.top30Delta !== a.top30Delta) return b.top30Delta - a.top30Delta;
      const kindOrder = { 'rank-up': 0, ascend: 1, 'sig-up': 2 } as const;
      const ak = kindOrder[a.move.kind];
      const bk = kindOrder[b.move.kind];
      if (ak !== bk) return ak - bk;
      return a.championName.localeCompare(b.championName);
    })
    .slice(0, topN);
}

export type MoveGroups = {
  rankUps: ScoredMove[];
  ascensions: ScoredMove[];
  sigUps: ScoredMove[];
  /** Rank-ups flagged ascend-first, kept apart from the ones to do now. */
  deferredRankUps: ScoredMove[];
};

/**
 * The best moves for each kind of resource, each list ranked by prestige gain.
 *
 * Catalysts, ascension materials and sig stones can't be swapped for one
 * another, so a rank-up never competes with an ascension for the same spend.
 * On one shared list it always wins anyway: R4→R5 adds about 19% to a
 * champion and one ascension step 8%, so a roster with a dozen R4 champions
 * would never be shown an ascension. Moves that add no prestige are left out.
 */
export function optimiseByKind(
  roster: ChampionState[],
  championLookup: Map<string, Champion>,
  perGroup = 6,
  overrides?: BHROverrideMap,
): MoveGroups {
  const gains = optimise(roster, championLookup, Infinity, overrides).filter(
    (m) => m.top30Delta > 0,
  );
  const best = (keep: (m: ScoredMove) => boolean) =>
    gains.filter(keep).slice(0, perGroup);

  return {
    rankUps: best((m) => m.move.kind === 'rank-up' && !m.deferRecommendation),
    ascensions: best((m) => m.move.kind === 'ascend'),
    sigUps: best((m) => m.move.kind === 'sig-up'),
    deferredRankUps: best((m) => m.deferRecommendation === 'ascend-first'),
  };
}
