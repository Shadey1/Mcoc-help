/**
 * Roster share API — retrieve, update, delete.
 *
 * GET    /api/share/<id>                            → returns stored share (sans deleteToken)
 * PUT    /api/share/<id>                            → live-share update; body { token, champions?, label?, mode?, lastSyncedAt? }
 * DELETE /api/share/<id>?token=<deleteToken>        → removes the share
 *
 * The deleteToken acts as both delete-auth and write-auth: the owner gets
 * it back from POST /api/share and stores it in localStorage. Live shares
 * use it to PUT roster updates; snapshot shares ignore it for writes.
 *
 * All endpoints validate the ID format strictly before hitting KV.
 */

interface Env {
  ROSTERS: KVNamespace;
}

const ID_PATTERN = /^[A-Za-z0-9]{8}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9]{16}$/;

// Six months in seconds — same TTL as POST, so a PUT effectively refreshes
// the expiry (KV needs the TTL on every put). Owners pinging a stale live
// share keeps it alive; an abandoned one expires on schedule.
const SHARE_TTL_SECONDS = 60 * 60 * 24 * 30 * 6;

const MAX_PAYLOAD_BYTES = 50_000;
const MAX_CHAMPIONS = 500;
const MIN_CHAMPIONS = 1;
const MAX_CHAMPION_ID_LEN = 200;

// Live-save limit, per share. The count lives inside the share record so it
// costs no KV writes of its own: the free plan allows only 1,000 a day for the
// whole account, and separate counter keys made every save cost three.
// Clients debounce saves to one per 10s, so normal editing stays under this.
const SAVE_LIMIT_HOUR = 120;
const HOUR_MS = 60 * 60 * 1000;

// An unchanged save is skipped, except once a day so that the expiry and the
// "synced" time still move forward for a share that is in use.
const UNCHANGED_REFRESH_MS = 24 * HOUR_MS;

const VALID_RANKS = new Set([3, 4, 5, 6]);
const VALID_ASCENSIONS = new Set(['A0', 'A1', 'A2', 'A3', 'A4']);
const VALID_MODES = new Set(['snapshot', 'live']);

type ShareMode = 'snapshot' | 'live';

type ChampionState = {
  championId: string;
  rank: 3 | 4 | 5 | 6;
  sig: number;
  ascension: 'A0' | 'A1' | 'A2' | 'A3' | 'A4';
};

type StoredShare = {
  label: string | null;
  champions: ChampionState[];
  mode?: ShareMode; // optional on legacy entries
  createdAt: string;
  expiresAt: string;
  lastSyncedAt?: string;
  deleteToken: string;
  /** Saves made in the current clock hour. Never returned to clients. */
  saves?: { hour: number; count: number };
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      // Live shares update over time; cache aggressively only when the
      // recipient explicitly asks for a snapshot. 10s is short enough that
      // a live recipient seeing stale data is bounded but still saves
      // some KV reads under polling.
      'cache-control': status === 200 ? 'public, max-age=10' : 'no-store',
    },
  });
}

function errorResponse(message: string, status = 400): Response {
  return jsonResponse({ error: message }, status);
}

function validateChampions(value: unknown): { ok: true; champions: ChampionState[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) {
    return { ok: false, error: 'champions must be an array' };
  }
  if (value.length < MIN_CHAMPIONS) {
    return { ok: false, error: 'champions array is empty' };
  }
  if (value.length > MAX_CHAMPIONS) {
    return { ok: false, error: `champions array too long (max ${MAX_CHAMPIONS})` };
  }
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (typeof c !== 'object' || c === null) {
      return { ok: false, error: `champion at index ${i} is not an object` };
    }
    const champ = c as Record<string, unknown>;
    if (typeof champ.championId !== 'string' || champ.championId.length === 0) {
      return { ok: false, error: `champion at index ${i}: invalid championId` };
    }
    if (champ.championId.length > MAX_CHAMPION_ID_LEN) {
      return { ok: false, error: `champion at index ${i}: championId too long` };
    }
    if (typeof champ.rank !== 'number' || !VALID_RANKS.has(champ.rank)) {
      return { ok: false, error: `champion at index ${i}: rank must be 3, 4, 5, or 6` };
    }
    if (typeof champ.sig !== 'number' || champ.sig < 0 || champ.sig > 200) {
      return { ok: false, error: `champion at index ${i}: sig must be 0-200` };
    }
    if (typeof champ.ascension !== 'string' || !VALID_ASCENSIONS.has(champ.ascension)) {
      return { ok: false, error: `champion at index ${i}: ascension must be A0 to A4` };
    }
  }
  return { ok: true, champions: value as ChampionState[] };
}

export const onRequestGet: PagesFunction<Env> = async ({ params, env }) => {
  const id = String(params.id ?? '');
  if (!ID_PATTERN.test(id)) {
    return errorResponse('invalid share ID format', 400);
  }

  const raw = await env.ROSTERS.get(`share:${id}`);
  if (!raw) {
    return errorResponse('share not found or expired', 404);
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return errorResponse('stored share is corrupt', 500);
  }

  // Don't return the delete token or the save counter to recipients
  const { deleteToken: _, saves: _saves, ...publicShare } = parsed;

  // Legacy entries pre-date the mode/lastSyncedAt fields. Surface stable
  // defaults so the client doesn't need to special-case them.
  if (publicShare.mode === undefined) publicShare.mode = 'snapshot';
  if (publicShare.lastSyncedAt === undefined) {
    publicShare.lastSyncedAt = publicShare.createdAt;
  }

  return jsonResponse(publicShare);
};

export const onRequestPut: PagesFunction<Env> = async ({ params, env, request }) => {
  const id = String(params.id ?? '');
  if (!ID_PATTERN.test(id)) {
    return errorResponse('invalid share ID format', 400);
  }

  const contentLength = parseInt(request.headers.get('content-length') ?? '0', 10);
  if (contentLength > MAX_PAYLOAD_BYTES) {
    return errorResponse(`payload too large (max ${MAX_PAYLOAD_BYTES} bytes)`, 413);
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return errorResponse('invalid JSON', 400);
  }
  if (typeof raw !== 'object' || raw === null) {
    return errorResponse('payload must be a JSON object', 400);
  }
  const body = raw as Record<string, unknown>;

  if (typeof body.token !== 'string' || !TOKEN_PATTERN.test(body.token)) {
    return errorResponse('invalid token format', 400);
  }

  // Fetch the existing share to check the token and merge updates onto.
  const existingRaw = await env.ROSTERS.get(`share:${id}`);
  if (!existingRaw) {
    return errorResponse('share not found or expired', 404);
  }
  let existing: StoredShare;
  try {
    existing = JSON.parse(existingRaw);
  } catch {
    return errorResponse('stored share is corrupt', 500);
  }
  if (existing.deleteToken !== body.token) {
    return errorResponse('invalid token', 403);
  }

  // Optional fields — only validate/apply what's provided.
  let nextChampions = existing.champions;
  if (body.champions !== undefined) {
    const check = validateChampions(body.champions);
    if (!check.ok) return errorResponse(check.error, 400);
    nextChampions = check.champions;
  }
  let nextLabel = existing.label;
  if (body.label !== undefined) {
    if (typeof body.label !== 'string') return errorResponse('label must be a string', 400);
    if (body.label.length > 100) return errorResponse('label too long (max 100 chars)', 400);
    nextLabel = body.label.length > 0 ? body.label : null;
  }
  let nextMode: ShareMode = existing.mode ?? 'snapshot';
  if (body.mode !== undefined) {
    if (typeof body.mode !== 'string' || !VALID_MODES.has(body.mode)) {
      return errorResponse("mode must be 'snapshot' or 'live'", 400);
    }
    nextMode = body.mode as ShareMode;
  }

  // KV can serve an old copy for a minute or so after a write. Comparing with
  // one could skip a real change (edit, then undo), so only trust the copy when
  // it is at least as new as the version the client last synced. A client that
  // doesn't say gets a write.
  const clientSyncedAt =
    typeof body.lastSyncedAt === 'string' ? Date.parse(body.lastSyncedAt) : NaN;

  const now = new Date();
  const unchanged =
    nextLabel === existing.label &&
    nextMode === (existing.mode ?? 'snapshot') &&
    JSON.stringify(nextChampions) === JSON.stringify(existing.champions);
  const lastSyncedAt = existing.lastSyncedAt ?? existing.createdAt;
  const copyIsCurrent = Date.parse(lastSyncedAt) >= clientSyncedAt;
  if (unchanged && copyIsCurrent && now.getTime() - Date.parse(lastSyncedAt) < UNCHANGED_REFRESH_MS) {
    return jsonResponse({
      id,
      mode: nextMode,
      lastSyncedAt,
      expiresAt: existing.expiresAt,
    });
  }

  const hour = Math.floor(now.getTime() / HOUR_MS);
  const savesThisHour = existing.saves?.hour === hour ? existing.saves.count : 0;
  if (savesThisHour >= SAVE_LIMIT_HOUR) {
    return errorResponse(
      `rate limit: ${SAVE_LIMIT_HOUR} live-share updates per hour exceeded`,
      429,
    );
  }

  const expiresAt = new Date(now.getTime() + SHARE_TTL_SECONDS * 1000);
  const updated: StoredShare = {
    label: nextLabel,
    champions: nextChampions,
    mode: nextMode,
    createdAt: existing.createdAt,
    expiresAt: expiresAt.toISOString(),
    lastSyncedAt: now.toISOString(),
    deleteToken: existing.deleteToken,
    saves: { hour, count: savesThisHour + 1 },
  };

  try {
    await env.ROSTERS.put(`share:${id}`, JSON.stringify(updated), {
      expirationTtl: SHARE_TTL_SECONDS,
    });
  } catch {
    return errorResponse('failed to store share', 500);
  }

  return jsonResponse({
    id,
    mode: updated.mode,
    lastSyncedAt: updated.lastSyncedAt,
    expiresAt: updated.expiresAt,
  });
};

export const onRequestDelete: PagesFunction<Env> = async ({ params, env, request }) => {
  const id = String(params.id ?? '');
  if (!ID_PATTERN.test(id)) {
    return errorResponse('invalid share ID format', 400);
  }

  const url = new URL(request.url);
  const token = url.searchParams.get('token') ?? '';
  if (!TOKEN_PATTERN.test(token)) {
    return errorResponse('invalid delete token format', 400);
  }

  const raw = await env.ROSTERS.get(`share:${id}`);
  if (!raw) {
    return errorResponse('share not found or already expired', 404);
  }

  let parsed: { deleteToken?: string };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return errorResponse('stored share is corrupt', 500);
  }

  if (parsed.deleteToken !== token) {
    // Don't leak whether the share exists vs. wrong token
    return errorResponse('invalid delete token', 403);
  }

  await env.ROSTERS.delete(`share:${id}`);
  return jsonResponse({ deleted: true });
};
