export interface ErrorLoggerOptions {
  /** Minimum interval (ms) before an identical formatted error is sent again. Defaults to 10_000. */
  cooldownMs?: number;
  /** Maximum character length of a formatted error message. Defaults to 1500. */
  maxLength?: number;
  /** Clock source for cooldown tracking (injectable for tests). Defaults to `Date.now`. */
  now?: () => number;
  /** Maximum distinct messages retained in the cooldown map. Defaults to 200. */
  maxTracked?: number;
}

const DEFAULT_COOLDOWN_MS = 10_000;
const DEFAULT_MAX_LENGTH = 1500;
const DEFAULT_MAX_TRACKED = 200;

const BENIGN_RESIZE_OBSERVER = /ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/i;

/** Formats an unknown thrown value into a bounded single-string representation. */
export function formatError(err: unknown, maxLength = DEFAULT_MAX_LENGTH): string {
  const text = err instanceof Error ? `${err.message}${err.stack ? ` | ${err.stack}` : ""}` : String(err);
  return text.slice(0, maxLength);
}

/** Returns true for benign browser ResizeObserver loop notifications that should not be logged. */
export function isBenignError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return BENIGN_RESIZE_OBSERVER.test(msg);
}

/**
 * Creates a deduplicating, throttled error logger around `send`.
 * Returns `true` when `err` was forwarded to `send`, or `false` when ignored or throttled.
 */
export function createErrorLogger(
  send: (message: string) => unknown,
  opts: ErrorLoggerOptions = {},
): (err: unknown) => boolean {
  const cooldownMs = opts.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const maxLength = opts.maxLength ?? DEFAULT_MAX_LENGTH;
  const now = opts.now ?? Date.now;
  const maxTracked = opts.maxTracked ?? DEFAULT_MAX_TRACKED;
  const lastSent = new Map<string, number>();

  return (err: unknown): boolean => {
    if (isBenignError(err)) return false;

    const text = formatError(err, maxLength);
    const t = now();
    const prev = lastSent.get(text);
    if (prev !== undefined && t - prev < cooldownMs) return false;

    if (lastSent.size >= maxTracked && !lastSent.has(text)) {
      for (const [k, ts] of lastSent) {
        if (t - ts >= cooldownMs) lastSent.delete(k);
      }
      if (lastSent.size >= maxTracked) {
        const oldest = lastSent.keys().next().value;
        if (oldest !== undefined) lastSent.delete(oldest);
      }
    }

    lastSent.set(text, t);
    try {
      void Promise.resolve(send(text)).catch(() => undefined);
    } catch {
      // Never let error logging throw recursively.
    }
    return true;
  };
}
