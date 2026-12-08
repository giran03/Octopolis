// @vitest-environment happy-dom
// File flights and drags against a real (simulated) page: what flies, where it lands, and when a
// drag counts as leaving the window.
import { afterEach, describe, expect, it } from "vitest";
import { leftWindow } from "./drag";
import { flyInto, landingFor, selectedItems } from "./fly";

const html = (markup: string) => {
  document.body.innerHTML = markup;
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("what flies", () => {
  it("only real file items of the active pane, never a parent folder in a column", () => {
    html(`
      <section class="pane active">
        <div class="miller"><div class="selected" id="parent">Parent folder</div></div>
        <div class="row selected" data-item id="a"></div>
        <div class="row" data-item id="b"></div>
        <div class="row selected" data-item id="c"></div>
      </section>
      <section class="pane"><div class="row selected" data-item id="other"></div></section>`);
    expect(selectedItems().map((e) => e.id)).toEqual(["a", "c"]);
  });

  it("a flight never throws, even where animations aren't available", () => {
    html(`<section class="pane active"><div class="row selected" data-item><svg></svg></div></section><button class="bin-btn"></button>`);
    expect(() => flyInto(selectedItems(), document.querySelector(".bin-btn"))).not.toThrow();
  });
});

describe("where a drop lands", () => {
  it("the bin takes files in from the top and bumps", () => {
    html(`<button class="bin-btn"><span id="glyph"></span></button>`);
    const bin = document.querySelector(".bin-btn")!;
    const landing = landingFor(document.getElementById("glyph"), 10, 10);
    expect(landing.fromTop).toBe(true);
    expect(landing.bumpEl).toBe(bin);
  });

  it("empty space lands at the pointer; in the other pane it drops in from above", () => {
    html(`<section class="pane" id="left"><div id="space"></div></section><section class="pane" id="right"><div id="space2"></div></section>`);
    const left = document.getElementById("left");
    expect(landingFor(document.getElementById("space"), 40, 50, left)).toEqual({ at: { x: 40, y: 50 }, bumpEl: null, fromTop: false });
    expect(landingFor(document.getElementById("space2"), 40, 50, left).fromTop).toBe(true);
  });
});

describe("leaving the window during a drag", () => {
  it("only counts when there's no element to go to and the pointer is outside", () => {
    expect(leftWindow({ relatedTarget: null, clientX: 0, clientY: 0 })).toBe(true);
    expect(leftWindow({ relatedTarget: null, clientX: innerWidth + 5, clientY: 20 })).toBe(true);
    expect(leftWindow({ relatedTarget: null, clientX: 30, clientY: 40 })).toBe(false);
    expect(leftWindow({ relatedTarget: document.body, clientX: 0, clientY: 0 })).toBe(false);
  });
});
