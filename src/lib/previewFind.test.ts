// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  clearHighlights,
  collectHeadings,
  countOccurrences,
  highlightDom,
  isHtmlPreview,
  setActiveHit,
  stepHitIndex,
  wordCount,
} from "./previewFind";

describe("previewFind", () => {
  it("detects HTML previews by lang or extension", () => {
    expect(isHtmlPreview("code", "html", "index.html")).toBe(true);
    expect(isHtmlPreview("code", null, "page.HTM")).toBe(true);
    expect(isHtmlPreview("code", "typescript", "app.ts")).toBe(false);
    expect(isHtmlPreview("text", null, "notes.txt")).toBe(false);
    expect(isHtmlPreview("markdown", null, "readme.html")).toBe(false);
  });

  it("highlights and clears DOM text matches safely", () => {
    const root = document.createElement("div");
    root.innerHTML = `<p>Hello <strong>world</strong>, HELLO again!</p><script>hello()</script><button>hello</button>`;

    const ciHits = highlightDom(root, "hello", false);
    expect(ciHits).toHaveLength(2);
    expect(ciHits.map((h) => h.textContent)).toEqual(["Hello", "HELLO"]);

    setActiveHit(ciHits, 1, false);
    expect(ciHits[0].classList.contains("current")).toBe(false);
    expect(ciHits[1].classList.contains("current")).toBe(true);

    const csHits = highlightDom(root, "Hello", true);
    expect(csHits).toHaveLength(1);
    expect(csHits[0].textContent).toBe("Hello");

    clearHighlights(root);
    expect(root.querySelectorAll("mark.find-hit")).toHaveLength(0);
    expect(root.querySelector("p")?.textContent).toBe("Hello world, HELLO again!");
  });

  it("wraps active hit index properly", () => {
    expect(stepHitIndex(0, -1, 3)).toBe(2);
    expect(stepHitIndex(2, 1, 3)).toBe(0);
    expect(stepHitIndex(-1, 1, 4)).toBe(1);
    expect(stepHitIndex(0, 1, 0)).toBe(-1);
  });

  it("extracts unique heading ids for Markdown outline", () => {
    const root = document.createElement("article");
    root.innerHTML = `<h1>Intro</h1><h2>Setup</h2><h2>Setup</h2><h3>Details!</h3><h4> </h4>`;
    const headings = collectHeadings(root);
    expect(headings).toEqual([
      { id: "md-intro", level: 1, text: "Intro" },
      { id: "md-setup", level: 2, text: "Setup" },
      { id: "md-setup-1", level: 2, text: "Setup" },
      { id: "md-details", level: 3, text: "Details!" },
    ]);
    expect(root.querySelectorAll("h2")[1].id).toBe("md-setup-1");
  });

  it("counts occurrences and words", () => {
    expect(countOccurrences("ababa", "aba", false)).toBe(1);
    expect(countOccurrences("Foo foo FOO", "foo", false)).toBe(3);
    expect(countOccurrences("Foo foo FOO", "foo", true)).toBe(1);
    expect(countOccurrences("abc", "", false)).toBe(0);
    expect(wordCount("  one two\nthree  ")).toBe(3);
    expect(wordCount("   ")).toBe(0);
  });
});
