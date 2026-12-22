# CLAUDE.md — MCOC Prestige Tools

Read `architecture-v5.md` for the full spec. This file is the quick-start for a new session.

## What this is

A free web tool that answers "what should I do with my MCOC roster?" — roster-aware prestige optimisation. User inputs their 7-star champion roster; the tool returns atomic move recommendations (ranked by prestige delta), a ceiling/headroom view, and a sortable roster table.

## Tech stack (locked)

- Next.js 15 App Router, static export (`output: 'export'`)
- TypeScript strict, no `any`
- Tailwind CSS v4
- Vitest for engine tests
- Cloudflare Pages hosting
- Pure-TS engine in `packages/engine` — no runtime dependencies
- pnpm workspaces monorepo

## Repo structure

```
apps/web/          Next.js app (routes, components, lib)
packages/engine/   Pure TS optimisation engine (BHR, prestige, optimise, ceiling, costs)
data/              Champion JSON, formulas, generated artefacts, verified ground truth
scripts/           Seed ingestion, drift check, graph builder
```

## Current phase

**Phase 0: complete.** Engine math verified against ground-truth roster (§16) — 36,115 predicted vs 36,120 in-game, within 5 BHR aggregate.

**Phase 1 (web v1): shipped 2026-06-10.** Live on Cloudflare Pages, soft-launched to the alliance and posted to Reddit. Originally-scoped critical path all delivered:

1. Roster input with persistent local storage
2. Recommendations view (atomic + ceiling, cost-labelled)
3. Roster table view (sortable, filterable)
4. Champion list + detail pages (now also with synergies + clickable partner navigation)
5. Variant D visual direction
6. Cloudflare Pages deploy + alliance soft launch

Extras shipped alongside v1 (originally tagged v2):
- Multi-step planner ("next 10 moves" view)
- Alliance shared defender pool for /war. The season planner's "Place from" selector takes all rosters, the pool only (pins aside, picks weighted S > M > B) or exactly the diversity assignments; pool and assignments reach it from the same device, a BG bundle or a plan share
- 6★ relic catalog (statcasts + battlecasts) with per-relic calibration overrides
- BHR overrides for local roster-state calibration
- Champion synergies with partner-stub pages for non-7★ partners

**Phase 2 (post-launch): in progress.** Watching alliance + Reddit feedback; iterating on user-reported issues. Don't redo what's shipped — start from current state.

## What's out of scope (still v2/v3 territory)

- **Screenshot OCR import** — live behind `FEATURE_SCREENSHOT_IMPORT = false`. In alpha, accessible only via the always-visible "Seed portraits" tab. Stays gated until accuracy is solid.
- **Relic prestige optimiser** — engine math TBD. Champion prestige is 94% of total; relics are a separate loop.
- **User accounts / cloud sync** — local storage + KV-backed share links only.
- **APK extraction fallback** — Phase 4 contingency.

## Dormant Phase 3 code (behind feature flags)

These files are in the tree but not user-reachable in v1:

- `apps/web/lib/ocr/` — OCR pipeline, Tesseract wrapper, grid detection, champion matching, phash, BHR reverse lookup
- `apps/web/components/screenshot-import.tsx` — import surface
- `apps/web/components/confirmation-grid.tsx` — review UI after OCR

Entry point hidden by `FEATURE_SCREENSHOT_IMPORT = false` in `apps/web/components/roster-manager.tsx`. Do not enable for v1. Do not refactor or remove these files.

## Build & test

```bash
pnpm --filter engine test    # Engine unit tests (Vitest) — must pass
pnpm --filter web build      # Static export build — must pass
```

Engine tests reproduce the §16 ground-truth roster within +-30 BHR per champion and +-5 aggregate.

## Automated data refresh

`.github/workflows/data-refresh.yml` runs `scripts/auto-refresh.ts` daily (plus an ascension sweep, Fandom class refresh and MCOCHUB ability-text re-import on Mondays). It needs nobody at a keyboard:

- **Routine changes ship themselves.** New 7★ champions and BHR changes from MCOCHUB's feed, missing R4 curves from mcoc.gg (existing R4 curves are never overwritten: several are hand-calibrated), newly ascendable champions, AW guide edits and a new AW season are committed straight to main once engine tests and the web build pass. Commits are `data(auto): …` by `github-actions[bot]`.
- **Risky changes go to one PR** on the fixed branch `auto/data-refresh`, updated in place: a BHR swing over 3%, a class change on the wiki, a guide extraction with unmatched cells.
- **Imports never make the data worse.** The abilities importer merges: a card MCOCHUB stops showing is kept and tagged `retainedFrom` (the page says so), a page that parses to nothing keeps its previous kit, and if the numbers change on most lines at once the import is refused (exit 3) until a person passes `--accept-numbers`. Every previous version is in git; `git show <commit>:data/champions/abilities.json` recovers any of them.
- **Announced champions arrive as stubs.** Mondays also read the Fandom wiki's "Upcoming Playable Champions" table (plus newly created wiki pages) and add each as `sevenStarReleased: false` with a sentinel curve; the MCOCHUB feed fills BHR and flips it on release. They show in the champion list as "Not yet 7★" and stay out of engine math. Wiki pages for event-only champions with no 6★/7★ version (Doombots, Anti-Venomoids) are passed over, and a wiki title known to be a champion we hold under another name goes in `WIKI_TITLE_ALIASES` (mcoc.gg names in `ALIASES` in `scripts/lib/mcocgg.ts`).
- **Things it declines to do go to one issue**, "Data refresh needs a look": a new champion whose name nearly matches an existing one (a wiki page "Carina" when "Carina Tivan" exists), an ascension being removed.

Before hand-editing `data/champions/seed.json`, `data/champions/abilities.json` or `data/aw/`, pull: the bot may have committed. A seed entry with a real BHR curve and `sevenStarReleased: false` (Goldpool, Platinum Pool) is a deliberate exclusion and the refresh never releases it. The war planner serves whichever season `data/aw/current.ts` points at; the extractor advances it.

## Ground-truth roster (engine regression target)

Summoner mu3rto, captured 2026-05-06. Top-30 prestige: 38,410 (champion 36,120 + relic 2,290). See `architecture-v5.md` §16 for the full roster and verified multipliers. Engine changes must not regress against this data.

Key locked constants:
- R5 = 1.0000, R4 = 0.8431, R3 = 0.6906
- A0 = 1.00, A1 = 1.08, A2 = 1.08 × 1.08 applied step-wise with rounding to 10 after each step (Blue Marvel R5 sig 200 A2 = 47,200 in game; a single × 1.1664 gives 47,190). The unascended base is not rounded first (IIM R4 A1 = 36,780 needs 34,052.8 × 1.08). Compounding per Kabam's 2026-08 ascension update; was additive 1.16 pre-change.
- A3 (Banquet 2026) = a further × 1.08, same step-wise rounding. High Evolutionary R5 sig 200 A3 = 51,140 in game (Dave, 2026-12-22); the step rule on the published 40,600 gives 51,150, one display step high because that base is itself rounded. A4 is an ESTIMATE at one more × 1.08. Once an in-game A4 value is known, remove the A4 "estimate" notes in the UI (about, prestige, BHR reference, recommendations, scaling chart).

## Constraints

- Boring stack only. No new frameworks, no backend for the main app loop (share feature is the sole exception — Cloudflare KV).
- Cite data sources prominently: MCOCHUB (primary), mcoc.gg (cross-check), Fandom wiki (metadata, CC-BY-SA).
- No champion portrait images stored in repo — class icon fallback for v1, Fandom CDN hotlink planned for v2.
