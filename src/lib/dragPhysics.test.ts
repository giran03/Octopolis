import { describe, expect, it } from "vitest";
import { newCard, snap, step } from "./dragPhysics";

const run = (cards: ReturnType<typeof newCard>[], x: number, y: number, frames: number) => {
  let rest = false;
  for (let i = 0; i < frames && !rest; i++) rest = step(cards, x, y, 1 / 60);
  return rest;
};

describe("drag preview springs", () => {
  it("the cards reach the pointer and come to rest", () => {
    const cards = [newCard(0, 0), newCard(0, 0), newCard(0, 0)];
    expect(run(cards, 200, 100, 600)).toBe(true);
    for (const c of cards) {
      expect(c.x).toBeCloseTo(200, 0);
      expect(c.y).toBeCloseTo(100, 0);
      expect(c.s).toBeCloseTo(1, 2);
    }
  });

  it("back cards trail the front one", () => {
    const cards = [newCard(0, 0), newCard(0, 0), newCard(0, 0)];
    for (let i = 0; i < 6; i++) step(cards, 300, 0, 1 / 60);
    expect(cards[0].x).toBeGreaterThan(cards[1].x);
    expect(cards[1].x).toBeGreaterThan(cards[2].x);
  });

  it("moving right tilts the card", () => {
    const cards = [newCard(0, 0)];
    for (let i = 0; i < 8; i++) step(cards, 400, 0, 1 / 60);
    expect(cards[0].r).toBeGreaterThan(1);
  });

  it("a stalled frame doesn't fling the cards past the pointer", () => {
    const cards = [newCard(0, 0)];
    step(cards, 100, 0, 5);
    expect(cards[0].x).toBeLessThanOrEqual(100);
  });

  it("snap puts the cards at rest at once", () => {
    const cards = [newCard(0, 0), newCard(0, 0)];
    snap(cards, 50, 60);
    expect(step(cards, 50, 60, 1 / 60)).toBe(true);
  });
});
