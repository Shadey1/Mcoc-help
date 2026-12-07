'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

// Portraits are hotlinked from Fandom's CDN, which sits behind Cloudflare
// bot protection: a page that asks for hundreds of images at once gets
// challenge pages back instead of some of them. So portraits are requested
// only when they come near the screen, through one page-wide queue that
// keeps at most MAX_IN_FLIGHT requests open, and a failed one is retried
// twice with backoff before the class icon stays for good.

const MAX_IN_FLIGHT = 6;
const NEAR_SCREEN_MARGIN = '300px';
const RETRY_DELAYS_MS = [1500, 5000];

let inFlight = 0;
const waiting: Array<() => void> = [];

function pump(): void {
  while (inFlight < MAX_IN_FLIGHT && waiting.length > 0) {
    const grant = waiting.shift()!;
    inFlight += 1;
    grant();
  }
}

/** Queue for a request slot; returns a function that leaves the queue. */
function enqueue(grant: () => void): () => void {
  waiting.push(grant);
  pump();
  return () => {
    const i = waiting.indexOf(grant);
    if (i >= 0) waiting.splice(i, 1);
  };
}

function release(): void {
  inFlight = Math.max(0, inFlight - 1);
  pump();
}

// One shared observer for every portrait on the page.
const nearCallbacks = new WeakMap<Element, (near: boolean) => void>();
let observer: IntersectionObserver | null = null;

function observeNear(el: Element, onChange: (near: boolean) => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onChange(true);
    return () => {};
  }
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) nearCallbacks.get(entry.target)?.(entry.isIntersecting);
    },
    { rootMargin: NEAR_SCREEN_MARGIN },
  );
  nearCallbacks.set(el, onChange);
  observer.observe(el);
  return () => {
    observer?.unobserve(el);
    nearCallbacks.delete(el);
  };
}

type Phase = 'idle' | 'loading' | 'backoff' | 'loaded' | 'failed';

export type PortraitLoad = {
  /** Attach to the portrait's container: loading starts when it nears the screen. */
  containerRef: (el: HTMLElement | null) => void;
  /** Image source to render, or undefined while there is nothing to request. */
  src: string | undefined;
  loaded: boolean;
  onLoad: () => void;
  onError: () => void;
};

export function usePortraitLoad(portraitUrl: string | null | undefined): PortraitLoad {
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const [near, setNear] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>('idle');
  const holdingSlot = useRef(false);
  const retryTimer = useRef<number | undefined>(undefined);

  // Reset during render when the URL changes.
  const [trackedUrl, setTrackedUrl] = useState(portraitUrl);
  if (trackedUrl !== portraitUrl) {
    setTrackedUrl(portraitUrl);
    setAttempt(0);
    setPhase('idle');
  }

  const releaseSlot = useCallback(() => {
    if (!holdingSlot.current) return;
    holdingSlot.current = false;
    release();
  }, []);

  // Give back the slot and stop a pending retry on unmount or a new URL.
  useEffect(
    () => () => {
      window.clearTimeout(retryTimer.current);
      releaseSlot();
    },
    [portraitUrl, releaseSlot],
  );

  useEffect(() => (container ? observeNear(container, setNear) : undefined), [container]);

  // Queue while near the screen; leave the queue if scrolled away first.
  useEffect(() => {
    if (!portraitUrl || !near || phase !== 'idle') return undefined;
    return enqueue(() => {
      holdingSlot.current = true;
      setPhase('loading');
    });
  }, [portraitUrl, near, phase]);

  const onLoad = useCallback(() => {
    releaseSlot();
    setPhase('loaded');
  }, [releaseSlot]);

  const onError = useCallback(() => {
    releaseSlot();
    if (attempt >= RETRY_DELAYS_MS.length) {
      setPhase('failed');
      return;
    }
    setPhase('backoff');
    const delay = RETRY_DELAYS_MS[attempt]! + Math.random() * 1000;
    window.clearTimeout(retryTimer.current);
    retryTimer.current = window.setTimeout(() => {
      setAttempt((a) => a + 1);
      setPhase('idle');
    }, delay);
  }, [attempt, releaseSlot]);

  const requested = portraitUrl && (phase === 'loading' || phase === 'loaded');
  const src = !requested
    ? undefined
    : attempt > 0
      ? `${portraitUrl}${portraitUrl.includes('?') ? '&' : '?'}retry=${attempt}`
      : portraitUrl;

  return { containerRef: setContainer, src, loaded: phase === 'loaded', onLoad, onError };
}
