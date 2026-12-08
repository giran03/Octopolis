import { describe, expect, it } from "vitest";
import { applyCompletion, commonExtensions, completionsFor, depthBelow, finderScore, ghostFor, isFilterWord, isTightMatch, textOf, tokenAt, hasChip, toggleChip } from "./finderLogic";

const ctx = { exts: ["pdf", "png", "psd", "docx"], tags: ["work", "Family photos"] };

describe("finder query words", () => {
  it("finds the word around the caret", () => {
    expect(tokenAt("report ext:pd", 13)).toEqual({ start: 7, end: 13, text: "ext:pd" });
    expect(tokenAt("report ext:pd", 3)).toEqual({ start: 0, end: 6, text: "report" });
    expect(tokenAt("a ", 2)).toEqual({ start: 2, end: 2, text: "" });
  });

  it("tells filters from text", () => {
    expect(isFilterWord("ext:pdf")).toBe(true);
    expect(isFilterWord("DM:week")).toBe(true);
    expect(isFilterWord("c:")).toBe(false);
    expect(textOf("quarterly ext:pdf report dm:week")).toBe("quarterly report");
  });
});

describe("finder completions", () => {
  it("offers filter names for their first letters", () => {
    expect(completionsFor("ex", ctx).map((c) => c.insert)).toEqual(["ext:"]);
    expect(completionsFor("e", ctx)).toEqual([]);
    expect(completionsFor("ext:", ctx)).not.toContainEqual(expect.objectContaining({ insert: "ext:" }));
  });

  it("completes values, including the last item of an extension list", () => {
    expect(completionsFor("ext:p", ctx).map((c) => c.insert)).toEqual(["ext:pdf", "ext:png", "ext:psd"]);
    expect(completionsFor("ext:pdf,d", ctx).map((c) => c.insert)).toEqual(["ext:pdf,docx"]);
    expect(completionsFor("ext:pdf,p", ctx).map((c) => c.insert)).toEqual(["ext:pdf,png", "ext:pdf,psd"]);
    expect(completionsFor("dm:w", ctx).map((c) => c.insert)).toEqual(["dm:week"]);
    expect(completionsFor("type:", ctx).map((c) => c.insert)).toEqual(["type:file", "type:dir"]);
    expect(completionsFor("tag:fa", ctx).map((c) => c.insert)).toEqual(['tag:"Family photos"']);
    expect(completionsFor("nope:x", ctx)).toEqual([]);
  });

  it("puts a completion in place of the word, followed by a space", () => {
    const text = "report ex later";
    expect(applyCompletion(text, tokenAt(text, 9), "ext:")).toEqual({ text: "report ext: later", caret: 12 });
    expect(applyCompletion("ex", tokenAt("ex", 2), "ext:")).toEqual({ text: "ext: ", caret: 5 });
  });
});

describe("finder inline suggestion", () => {
  it("finishes the last word with the best name that starts with it", () => {
    expect(ghostFor("inv", ["Notes.txt", "Invoice 2026.pdf"])).toBe("oice 2026.pdf");
    expect(ghostFor("report inv", ["invoice.pdf"])).toBe("oice.pdf");
    expect(ghostFor("inv ", ["invoice.pdf"])).toBe("");
    expect(ghostFor("ext:p", ["ext:pdf"])).toBe("");
    expect(ghostFor("invoice.pdf", ["invoice.pdf"])).toBe("");
  });
});

describe("finder ranking", () => {
  const root = "C:\\proj";
  it("counts folders below the root", () => {
    expect(depthBelow(root, "C:\\proj\\a.txt")).toBe(0);
    expect(depthBelow("C:\\proj\\", "C:\\proj\\src\\deep\\a.txt")).toBe(2);
  });

  it("prefers an exact name, then past use, then shallower items", () => {
    const exact = finderScore({ path: "C:\\proj\\x\\y\\main.rs", score: 100 }, "main", root, 0);
    const prefix = finderScore({ path: "C:\\proj\\mainframe.txt", score: 100 }, "main", root, 0);
    expect(exact).toBeGreaterThan(prefix);
    const used = finderScore({ path: "C:\\proj\\a\\notes.md", score: 80 }, "no", root, 3);
    const fresh = finderScore({ path: "C:\\proj\\a\\notes.md", score: 80 }, "no", root, 0);
    expect(used).toBeGreaterThan(fresh);
    const shallow = finderScore({ path: "C:\\proj\\b.md", score: 80 }, "b", root, 0);
    const deep = finderScore({ path: "C:\\proj\\1\\2\\3\\b.md", score: 80 }, "b", root, 0);
    expect(shallow).toBeGreaterThan(deep);
  });

  it("tells a real match from letters scattered through a long name", () => {
    expect(isTightMatch([0, 1, 2, 3, 4, 5], "readme")).toBe(true);
    expect(isTightMatch([0, 1, 2, 7, 8, 9], "readme")).toBe(true);
    expect(isTightMatch([1, 6, 9, 14, 20, 23], "readme")).toBe(false);
    expect(isTightMatch([0, 1, 5, 6, 10, 11], "ab cd")).toBe(true);
  });

  it("lists the extensions of a folder, most common first", () => {
    expect(commonExtensions(["a.PNG", "b.png", "c.pdf", "README", ".gitignore", "d."])).toEqual(["png", "pdf"]);
  });
});

describe("filter chips", () => {
  it("adds a chip's filter, and removes it when clicked again", () => {
    expect(toggleChip("report", "type:file")).toBe("report type:file ");
    expect(hasChip("report type:file ", "type:file")).toBe(true);
    expect(toggleChip("report type:file ", "type:file")).toBe("report");
  });

  it("keeps one filter of each kind", () => {
    expect(toggleChip("report dm:today", "dm:week")).toBe("report dm:week ");
    expect(toggleChip("", "type:dir")).toBe("type:dir ");
    expect(hasChip("report ext:pdf", "ext:jpg")).toBe(false);
  });
});
