import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARRIVAL_MS, arrivals, DEPARTURE_MS } from "./arrivals";
import { settings } from "./settings";

describe("files arriving and leaving", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    settings.set({ transferMotion: true });
  });

  it("new arrivals animate in order, then count as ordinary", () => {
    arrivals.arrive(["C:\\To\\a.txt", "C:\\To\\B.txt"]);
    expect(arrivals.arrivalOf("c:\\to\\A.TXT")).toBe(0);
    expect(arrivals.arrivalOf("C:\\To\\b.txt")).toBe(1);
    expect(arrivals.arrivalOf("C:\\To\\c.txt")).toBeNull();
    vi.advanceTimersByTime(ARRIVAL_MS);
    expect(arrivals.arrivalOf("C:\\To\\a.txt")).toBeNull();
  });

  it("files being moved away look so until the move is over", () => {
    arrivals.leave(["C:\\From\\a.txt"]);
    expect(arrivals.isLeaving("c:\\from\\a.txt")).toBe(true);
    arrivals.settle(["C:\\From\\a.txt"]);
    expect(arrivals.isLeaving("C:\\From\\a.txt")).toBe(false);
  });

  it("a move that never reports back stops looking like it's leaving", () => {
    arrivals.leave(["C:\\From\\stuck.txt"]);
    vi.advanceTimersByTime(DEPARTURE_MS);
    expect(arrivals.isLeaving("C:\\From\\stuck.txt")).toBe(false);
  });

  it("does nothing with transfer animations off", () => {
    settings.set({ transferMotion: false });
    arrivals.arrive(["C:\\To\\off.txt"]);
    arrivals.leave(["C:\\From\\off.txt"]);
    expect(arrivals.arrivalOf("C:\\To\\off.txt")).toBeNull();
    expect(arrivals.isLeaving("C:\\From\\off.txt")).toBe(false);
  });
});
