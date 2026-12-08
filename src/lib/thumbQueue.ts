// One queue for every icon and thumbnail asked of Windows, so a folder full of pictures cannot flood the shell.
// The newest request runs first (while scrolling, that is what is on screen now), icons go before thumbnails,
// and a request nobody wants any more (its tile scrolled away) leaves the queue without ever reaching Windows.

/** Higher runs first: icons are small and fast, visible thumbnails next, warming caches last. */
export const Priority = { Prefetch: 0, Thumb: 1, Icon: 2 } as const;
export type Priority = (typeof Priority)[keyof typeof Priority];

/** Requests in flight at once. The backend has 4 shell workers; two more keep them busy without a deep backlog. */
const MAX_AT_ONCE = 6;

export class Cancelled extends Error {
  constructor() {
    super("cancelled");
  }
}

interface Waiting {
  readonly priority: Priority;
  readonly seq: number;
  readonly start: () => void;
  readonly fail: (e: unknown) => void;
}

let running = 0;
let seq = 0;
const waiting: Waiting[] = [];

/** The waiting request to run next: highest priority, then newest. */
function takeNext(): Waiting | undefined {
  let best = -1;
  for (let i = 0; i < waiting.length; i++) {
    const w = waiting[i];
    const b = best < 0 ? undefined : waiting[best];
    if (!b || w.priority > b.priority || (w.priority === b.priority && w.seq > b.seq)) best = i;
  }
  return best < 0 ? undefined : waiting.splice(best, 1)[0];
}

function pump() {
  while (running < MAX_AT_ONCE) {
    const next = takeNext();
    if (!next) return;
    running++;
    next.start();
  }
}

export interface Queued<T> {
  readonly promise: Promise<T>;
  /** Takes the request out of the queue if it has not started; it then rejects with `Cancelled`. Returns whether it did. */
  readonly cancel: () => boolean;
}

/** Queues `job`; it starts when a slot is free and nothing more urgent or newer is waiting. */
export function enqueue<T>(job: () => Promise<T>, priority: Priority): Queued<T> {
  let entry: Waiting | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    entry = {
      priority,
      seq: ++seq,
      start: () => {
        job()
          .then(resolve, reject)
          .finally(() => {
            running--;
            pump();
          });
      },
      fail: reject,
    };
  });
  waiting.push(entry!);
  pump();
  const cancel = () => {
    const i = waiting.indexOf(entry!);
    if (i < 0) return false;
    waiting.splice(i, 1);
    entry!.fail(new Cancelled());
    return true;
  };
  return { promise, cancel };
}

/** Requests waiting for a slot (for tests and diagnostics). */
export const queuedCount = () => waiting.length;
/** Requests running now (for tests and diagnostics). */
export const runningCount = () => running;
