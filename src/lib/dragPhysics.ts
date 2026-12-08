// Springs for the drag preview: each card chases the one in front of it (the first chases the
// pointer), so a stack trails and settles like a little chain. Plain numbers, no DOM, so it can be tested.

export interface Card {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Tilt in degrees and its speed. */
  r: number;
  vr: number;
  /** Size, popping from small to 1 when the drag starts. */
  s: number;
  vs: number;
}

/** Stiffness of each card's spring, front to back: later cards are looser, so they lag. */
const STIFF = [560, 380, 260] as const;
/** Fraction of critical damping: below 1 overshoots a little, which reads as weight. */
const DAMPING = 0.68;
const TILT_PER_SPEED = 0.022;
const MAX_TILT = 16;
/** A resting fan, so a stack reads as several files even when still. */
const FAN = [0, -6, 7] as const;
/** Longest step integrated at once: a stalled frame must not fling the cards. */
const MAX_DT = 1 / 30;

export const newCard = (x: number, y: number): Card => ({ x, y, vx: 0, vy: 0, r: 0, vr: 0, s: 0.45, vs: 0 });

function spring(pos: number, vel: number, target: number, k: number, dt: number): [number, number] {
  const c = 2 * Math.sqrt(k) * DAMPING;
  const v = vel + (k * (target - pos) - c * vel) * dt;
  return [pos + v * dt, v];
}

/** Advances every card by `dtSeconds` toward the pointer; returns true once all are at rest. */
export function step(cards: Card[], px: number, py: number, dtSeconds: number): boolean {
  const dt = Math.min(Math.max(dtSeconds, 0), MAX_DT);
  let resting = true;
  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    const k = STIFF[Math.min(i, STIFF.length - 1)];
    const lead = i === 0 ? { x: px, y: py } : cards[i - 1];
    [c.x, c.vx] = spring(c.x, c.vx, lead.x, k, dt);
    [c.y, c.vy] = spring(c.y, c.vy, lead.y, k, dt);
    const tilt = Math.max(-MAX_TILT, Math.min(MAX_TILT, c.vx * TILT_PER_SPEED)) + FAN[Math.min(i, FAN.length - 1)];
    [c.r, c.vr] = spring(c.r, c.vr, tilt, 300, dt);
    [c.s, c.vs] = spring(c.s, c.vs, 1, 420, dt);
    const moving = Math.abs(c.vx) + Math.abs(c.vy) + Math.abs(c.vr) + Math.abs(c.vs) * 100 > 0.5;
    const away = Math.abs(lead.x - c.x) + Math.abs(lead.y - c.y) > 0.3;
    if (moving || away) resting = false;
  }
  return resting;
}

/** Sets every card straight at its resting place (reduced motion). */
export function snap(cards: Card[], px: number, py: number) {
  cards.forEach((c, i) => Object.assign(c, { x: px, y: py, vx: 0, vy: 0, r: FAN[Math.min(i, FAN.length - 1)], vr: 0, s: 1, vs: 0 }));
}
