/**
 * Minimal typed wrapper around Umami's client-side tracker.
 *
 * Umami is loaded via <Script> in the root layout from cloud.umami.is. It
 * attaches `window.umami.track(...)`. The script can arrive after an on-mount
 * event has fired, so early events are held for up to 15s and sent once it is
 * there. If it never arrives (ad blockers) they are dropped silently.
 *
 * Six events only. Resist adding more.
 *
 *   roster_built          — first champion lands in an otherwise empty roster
 *                          (or a URL/OCR import populates one). Activation.
 *   roster_updated        — someone changes a roster they built in an earlier
 *                          session. At most once per session. Retention.
 *   recommendation_viewed — recommendations panel renders with real data.
 *                          The value moment.
 *   share_clicked         — user copies a share URL. `link: 'view'` is
 *                          "worth passing on"; 'sync' is their own device.
 *   shared_roster_opened  — someone else's /r/ link loads. At most once per
 *                          share per session.
 *   war_plan_made         — a war placement is exported or its link copied.
 *
 * "Session" here is sessionStorage: one browser tab until it closes. Nothing
 * that identifies a person, roster or share is sent.
 */

export type RosterSizeBand = '1-9' | '10-29' | '30-99' | '100+';

export type UmamiEventData = {
  roster_built: { method: 'manual' | 'ocr' | 'url' | 'sync-url' };
  roster_updated: {
    action: 'add' | 'bulk' | 'edit' | 'remove' | 'move_done';
  };
  recommendation_viewed: {
    visitor: 'new' | 'returning';
    roster_size: RosterSizeBand;
  };
  share_clicked: { link: 'view' | 'sync' };
  shared_roster_opened: { mode: 'live' | 'snapshot' };
  war_plan_made: {
    tool: 'planner' | 'diversity';
    method: 'image' | 'text' | 'link';
  };
};

export type UmamiEvent = keyof UmamiEventData;

declare global {
  interface Window {
    umami?: {
      track: (event: string, data?: Record<string, unknown>) => void;
    };
  }
}

const SESSION_PREFIX = 'mcoc-help-analytics:';
const BUILT_KEY = 'roster_built';
const FLUSH_INTERVAL_MS = 250;
const FLUSH_GIVE_UP_MS = 15_000;

// Fallback for browsers that block sessionStorage: lasts until a reload.
const memoryFlags = new Set<string>();

function hasSessionFlag(key: string): boolean {
  if (memoryFlags.has(key)) return true;
  try {
    return window.sessionStorage.getItem(SESSION_PREFIX + key) !== null;
  } catch {
    return false;
  }
}

function setSessionFlag(key: string): void {
  memoryFlags.add(key);
  try {
    window.sessionStorage.setItem(SESSION_PREFIX + key, '1');
  } catch {
    // Storage blocked. The in-memory flag still covers this page load.
  }
}

let pending: Array<{ event: UmamiEvent; data: Record<string, unknown> }> = [];
let flushTimer: number | null = null;
let flushStartedAt = 0;

function send(event: UmamiEvent, data: Record<string, unknown>): void {
  try {
    window.umami?.track(event, data);
  } catch {
    // Analytics must never break the page.
  }
}

function stopFlushing(): void {
  if (flushTimer !== null) window.clearInterval(flushTimer);
  flushTimer = null;
  pending = [];
}

function flush(): void {
  if (window.umami) {
    const queued = pending;
    stopFlushing();
    for (const { event, data } of queued) send(event, data);
  } else if (Date.now() - flushStartedAt > FLUSH_GIVE_UP_MS) {
    stopFlushing();
  }
}

export function trackEvent<E extends UmamiEvent>(
  event: E,
  data: UmamiEventData[E],
): void {
  if (typeof window === 'undefined') return;
  // Remembered so edits made while still building don't count as a return
  // visit, and so recommendation_viewed can tell new from returning.
  if (event === 'roster_built') setSessionFlag(BUILT_KEY);

  if (window.umami) {
    // Anything still queued goes first so events stay in order.
    if (pending.length > 0) flush();
    send(event, data);
    return;
  }
  pending.push({ event, data });
  if (flushTimer === null) {
    flushStartedAt = Date.now();
    flushTimer = window.setInterval(flush, FLUSH_INTERVAL_MS);
  }
}

/** Call from user edits only, never from the share-sync hooks. */
export function trackRosterUpdated(
  action: UmamiEventData['roster_updated']['action'],
): void {
  if (typeof window === 'undefined') return;
  if (hasSessionFlag(BUILT_KEY) || hasSessionFlag('roster_updated')) return;
  setSessionFlag('roster_updated');
  trackEvent('roster_updated', { action });
}

export function trackRecommendationViewed(rosterSize: number): void {
  if (typeof window === 'undefined') return;
  trackEvent('recommendation_viewed', {
    visitor: hasSessionFlag(BUILT_KEY) ? 'new' : 'returning',
    roster_size: rosterSizeBand(rosterSize),
  });
}

/** The share id only de-duplicates locally. It is never sent. */
export function trackSharedRosterOpened(
  shareId: string,
  mode: 'live' | 'snapshot',
): void {
  if (typeof window === 'undefined') return;
  const key = `shared_roster_opened:${shareId}`;
  if (hasSessionFlag(key)) return;
  setSessionFlag(key);
  trackEvent('shared_roster_opened', { mode });
}

export function rosterSizeBand(size: number): RosterSizeBand {
  if (size < 10) return '1-9';
  if (size < 30) return '10-29';
  if (size < 100) return '30-99';
  return '100+';
}
