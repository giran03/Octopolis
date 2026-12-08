// @vitest-environment happy-dom
// The drag preview on a (simulated) page: it appears, and a drop nobody took fades it out
// instead of flying the cards into whatever was under the pointer.
import { describe, expect, it, vi } from "vitest";
import { endGhost, startGhost } from "./dragGhost";

vi.mock("../components/Extras", () => ({ GridThumb: () => document.createElement("span") }));

const item = { path: "C:\\a.txt", modified: 0, name: "a.txt", dir: false };

describe("drag preview", () => {
  it("shows at most three cards and a count", () => {
    startGhost([item, item, item, item], 7, false, 10, 10);
    const root = document.querySelector(".drag-ghost")!;
    expect(root.querySelectorAll(".drag-ghost-card")).toHaveLength(3);
    expect(root.querySelector(".drag-ghost-count")?.textContent).toBe("7");
    endGhost(true);
    expect(document.querySelector(".drag-ghost")).toBeNull();
  });

  it("a drop nobody took fades out instead of landing", () => {
    document.body.insertAdjacentHTML("beforeend", `<button class="bin-btn" id="bin"></button>`);
    startGhost([item], 1, false, 10, 10);
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(drop, { clientX: 20, clientY: 20 });
    document.getElementById("bin")!.dispatchEvent(drop);
    // No drop zone called preventDefault.
    endGhost();
    expect(document.querySelector(".drag-ghost")?.classList.contains("leaving")).toBe(true);
  });
});
