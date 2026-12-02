import { describe, expect, it, vi } from "vitest";
import { createErrorLogger, formatError, isBenignError } from "./errorLog";

describe("formatError", () => {
  it("formats Error instances with message and stack", () => {
    const err = new Error("boom");
    const formatted = formatError(err);
    expect(formatted).toContain("boom");
    expect(formatted).toContain(" | ");
    expect(formatted).toContain("errorLog.test.ts");
  });

  it("formats Error without stack without trailing separator", () => {
    const err = new Error("no stack");
    err.stack = "";
    expect(formatError(err)).toBe("no stack");
  });

  it("formats non-Error values via String()", () => {
    expect(formatError("plain string")).toBe("plain string");
    expect(formatError(42)).toBe("42");
    expect(formatError(null)).toBe("null");
    expect(formatError(undefined)).toBe("undefined");
  });

  it("caps formatted output to 1500 characters by default", () => {
    const long = "x".repeat(3000);
    expect(formatError(long)).toHaveLength(1500);
  });

  it("caps Error message + stack to custom maxLength", () => {
    const err = new Error("a".repeat(200));
    expect(formatError(err, 50)).toHaveLength(50);
  });
});

describe("isBenignError", () => {
  it("detects ResizeObserver loop notifications as string or Error", () => {
    expect(isBenignError("ResizeObserver loop completed with undelivered notifications.")).toBe(true);
    expect(isBenignError("ResizeObserver loop limit exceeded")).toBe(true);
    expect(isBenignError(new Error("ResizeObserver loop completed with undelivered notifications."))).toBe(true);
    expect(isBenignError(new Error("ResizeObserver loop limit exceeded"))).toBe(true);
  });

  it("does not ignore real errors", () => {
    expect(isBenignError(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(isBenignError("NetworkError")).toBe(false);
  });
});

describe("createErrorLogger", () => {
  it("forwards formatted errors to send", () => {
    const send = vi.fn();
    const log = createErrorLogger(send, { now: () => 1000 });

    expect(log("something broke")).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("something broke");
  });

  it("ignores benign ResizeObserver loop notifications", () => {
    const send = vi.fn();
    const log = createErrorLogger(send);

    expect(log("ResizeObserver loop completed with undelivered notifications.")).toBe(false);
    expect(log("ResizeObserver loop limit exceeded")).toBe(false);
    expect(log(new Error("ResizeObserver loop completed with undelivered notifications."))).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("deduplicates identical messages within the cooldown window", () => {
    let time = 1000;
    const send = vi.fn();
    const log = createErrorLogger(send, { cooldownMs: 10_000, now: () => time });

    expect(log("repeat error")).toBe(true);
    time += 1000;
    expect(log("repeat error")).toBe(false);
    time += 8999;
    expect(log("repeat error")).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);

    // At exactly cooldownMs, it is allowed again.
    time += 1;
    expect(log("repeat error")).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("does not suppress distinct error messages during cooldown", () => {
    let time = 0;
    const send = vi.fn();
    const log = createErrorLogger(send, { cooldownMs: 10_000, now: () => time });

    expect(log("error A")).toBe(true);
    time += 100;
    expect(log("error B")).toBe(true);
    expect(log("error A")).toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenNthCalledWith(1, "error A");
    expect(send).toHaveBeenNthCalledWith(2, "error B");
  });

  it("deduplicates Error instances with identical formatted output", () => {
    let time = 5000;
    const send = vi.fn();
    const log = createErrorLogger(send, { cooldownMs: 10_000, now: () => time });

    const err1 = new Error("same");
    err1.stack = "Error: same\n at fn";
    const err2 = new Error("same");
    err2.stack = "Error: same\n at fn";

    expect(log(err1)).toBe(true);
    time += 500;
    expect(log(err2)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("swallows synchronous throws and rejected promises from send", async () => {
    const syncThrow = createErrorLogger(() => {
      throw new Error("ipc down");
    });
    expect(() => syncThrow("first")).not.toThrow();

    const asyncReject = createErrorLogger(() => Promise.reject(new Error("ipc rejected")));
    expect(asyncReject("second")).toBe(true);
    await Promise.resolve();
  });

  it("prunes expired entries when maxTracked is reached", () => {
    let time = 0;
    const send = vi.fn();
    const log = createErrorLogger(send, { cooldownMs: 1000, maxTracked: 2, now: () => time });

    expect(log("err1")).toBe(true);
    time = 500;
    expect(log("err2")).toBe(true);
    // err1 is expired at time = 1500
    time = 1500;
    expect(log("err3")).toBe(true);
    // err1 was pruned, so logging it again sends
    expect(log("err1")).toBe(true);
    expect(send).toHaveBeenCalledTimes(4);
  });
});
