import { describe, expect, it } from "vitest";
import { groupProjectsByRoot } from "./projectGroups";

describe("groupProjectsByRoot", () => {
  it("merges nested project artifacts under their root project folder", () => {
    const groups = groupProjectsByRoot([
      {
        project: "SuiDock",
        kind: "Rust",
        path: "X:\\_DEV\\Vibe Projects\\SuiDock\\target",
        bytes: 59_600,
        files: 100,
      },
      {
        project: ".scripts",
        kind: "Python",
        path: "X:\\_DEV\\Vibe Projects\\SuiDock\\.scripts\\__pycache__",
        bytes: 8,
        files: 2,
      },
      {
        project: "Takoception",
        kind: "Rust",
        path: "X:\\_DEV\\Vibe Projects\\Takoception\\target",
        bytes: 20_000,
        files: 50,
      },
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0].name).toBe("SuiDock");
    expect(groups[0].rootPath).toBe("X:\\_DEV\\Vibe Projects\\SuiDock");
    expect(groups[0].totalBytes).toBe(59_608);
    expect(groups[0].kinds).toEqual(["Rust", "Python"]);
    expect(groups[0].items.map((i) => i.relPath)).toEqual(["target", ".scripts\\__pycache__"]);

    expect(groups[1].name).toBe("Takoception");
    expect(groups[1].items).toHaveLength(1);
  });

  it("handles empty list cleanly", () => {
    expect(groupProjectsByRoot([])).toEqual([]);
  });
});
