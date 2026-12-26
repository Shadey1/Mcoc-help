import type { Ascension, Champion, ChampionState, Rank } from './types.js';
import { ASCENSIONS, MAX_ASCENSION, ascensionLevel } from './types.js';
import { calculateBHR, type BHROverrideMap } from './bhr.js';
import { getTop30Ids, top30Cutoff } from './prestige.js';

const MAX_RANK = 5;
const MAX_SIG = 200;

/** A state that would put a champion in the top 30. */
export interface BreakpointTarget {
  rank: Rank;
  sig: number;
  ascension: Ascension;
  bhr: number;
  /** Unrounded prestige gain from displacing the current #30. */
  gain: number;
  /** Rank steps + ascension steps from the current state. */
  steps: number;
}

export type Breakpoint =
  | { kind: 'in-top-30' }
  /** Reachable at the current sig. Cheapest route first; never empty. */
  | { kind: 'routes'; routes: BreakpointTarget[] }
  /** Only reachable with more sig, at R5 and the highest ascension. */
  | { kind: 'needs-sig'; target: BreakpointTarget }
  | { kind: 'never' };

/**
 * For every champion in the roster, the cheapest rank/ascension states that
 * would beat the current #30, keyed by champion ID.
 *
 * Breaking in means strictly beating the cutoff; a tie displaces nobody.
 * Each champion is judged on its own, as if nothing else on the roster
 * changes. Rosters of 30 or fewer are entirely in the top 30.
 */
export function computeBreakpoints(
  roster: ChampionState[],
  championLookup: Map<string, Champion>,
  overrides?: BHROverrideMap,
): Map<string, Breakpoint> {
  const cutoff = top30Cutoff(roster, championLookup, overrides);
  const top30Ids = getTop30Ids(roster, championLookup, overrides);

  return new Map(
    roster.map((state): [string, Breakpoint] => {
      if (top30Ids.has(state.championId)) {
        return [state.championId, { kind: 'in-top-30' }];
      }
      // getTop30Ids has already thrown if any champion is missing.
      const champion = championLookup.get(state.championId)!;
      return [state.championId, findBreakpoint(champion, state, cutoff, overrides)];
    }),
  );
}

function findBreakpoint(
  champion: Champion,
  state: ChampionState,
  cutoff: number,
  overrides: BHROverrideMap | undefined,
): Breakpoint {
  const ascensions = champion.ascendable
    ? ASCENSIONS.slice(ascensionLevel(state.ascension), ascensionLevel(MAX_ASCENSION) + 1)
    : [state.ascension];

  /** The target at this state, or null if it doesn't beat the cutoff. */
  function tryState(rank: Rank, ascension: Ascension, sig: number): BreakpointTarget | null {
    const bhr = calculateBHR(champion, { ...state, rank, ascension, sig }, overrides);
    if (bhr <= cutoff) return null;
    return {
      rank,
      sig,
      ascension,
      bhr,
      gain: (bhr - cutoff) / 30,
      steps:
        rank - state.rank + ascensionLevel(ascension) - ascensionLevel(state.ascension),
    };
  }

  const routes: BreakpointTarget[] = [];
  // Ranks run upwards, so a higher rank only earns a route by needing less
  // ascension than every lower rank that already gets in.
  let lowestAscension = Infinity;
  for (let rank = state.rank; rank <= MAX_RANK; rank++) {
    for (const ascension of ascensions) {
      if (ascensionLevel(ascension) >= lowestAscension) break;
      const target = tryState(rank as Rank, ascension, state.sig);
      if (target) {
        routes.push(target);
        lowestAscension = ascensionLevel(ascension);
        break;
      }
    }
  }
  if (routes.length > 0) {
    routes.sort(
      (a, b) =>
        a.steps - b.steps || ascensionLevel(a.ascension) - ascensionLevel(b.ascension),
    );
    return { kind: 'routes', routes };
  }

  // Scan rather than bisect: a pinned override can make BHR non-monotonic in sig.
  const topAscension = ascensions[ascensions.length - 1]!;
  for (let sig = state.sig + 1; sig <= MAX_SIG; sig++) {
    const target = tryState(MAX_RANK, topAscension, sig);
    if (target) return { kind: 'needs-sig', target };
  }
  return { kind: 'never' };
}
