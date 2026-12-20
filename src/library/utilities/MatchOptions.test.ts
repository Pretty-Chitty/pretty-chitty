import { describe, expect, it } from "vitest";
import type { SelectablePropertyInfo } from "./Annotations";
import { checkMatchOptionRestrictions, conditionMatches, playerCountAllowed, resolveMatchOptions } from "./MatchOptions";

const opts: SelectablePropertyInfo[] = [
  {
    fieldName: "map",
    currentValue: "big",
    config: {
      label: "Map",
      choices: [
        { id: "solo", players: [1] },
        { id: "duel", players: { min: 2, max: 2 } },
        { id: "big", players: { min: 3 } },
        { id: "mid", players: { min: 3, max: 5 } },
      ],
    },
  },
  {
    fieldName: "difficulty",
    currentValue: "normal",
    config: { label: "Difficulty", choices: [{ id: "easy" }, { id: "normal" }, { id: "hard" }] },
  },
  {
    fieldName: "variant",
    currentValue: "a",
    config: {
      label: "Variant",
      choices: [
        { id: "a" },
        { id: "b", whenNot: { difficulty: "hard" } },
        { id: "c", when: [{ map: "solo" }, { map: "duel", difficulty: "easy" }] },
      ],
    },
  },
  {
    fieldName: "soloStart",
    currentValue: "standard",
    config: { label: "Solo start", when: { map: "solo" }, choices: [{ id: "standard" }, { id: "easy" }] },
  },
  {
    fieldName: "modules",
    currentValue: ["x"],
    config: {
      label: "Modules",
      multiple: true,
      choices: [{ id: "x" }, { id: "y", whenNot: { difficulty: ["hard"] } }, { id: "z", players: { max: 4 } }],
    },
  },
];

const ids = (r: ReturnType<typeof resolveMatchOptions>, field: string) =>
  r.visible.find((v) => v.option.fieldName === field)?.choices.map((c) => c.id);

describe("playerCountAllowed", () => {
  it("handles lists, ranges, open ends and unknown counts", () => {
    expect(playerCountAllowed([1, 3], 3)).toBe(true);
    expect(playerCountAllowed([1, 3], 2)).toBe(false);
    expect(playerCountAllowed({ min: 3 }, 9)).toBe(true);
    expect(playerCountAllowed({ max: 2 }, 3)).toBe(false);
    expect(playerCountAllowed({ min: 3 }, undefined)).toBe(true);
    expect(playerCountAllowed(undefined, 3)).toBe(true);
  });
});

describe("conditionMatches", () => {
  it("ANDs fields in a clause, ORs ids and clauses, and matches multi-select by overlap", () => {
    expect(conditionMatches({ a: "1", b: ["2", "3"] }, { a: "1", b: "3" })).toBe(true);
    expect(conditionMatches({ a: "1", b: "2" }, { a: "1", b: "3" })).toBe(false);
    expect(conditionMatches([{ a: "9" }, { b: "3" }], { a: "1", b: "3" })).toBe(true);
    expect(conditionMatches({ m: "y" }, { m: ["x", "y"] })).toBe(true);
    expect(conditionMatches({ m: "z" }, { m: ["x", "y"] })).toBe(false);
    expect(conditionMatches({ missing: "1" }, {})).toBe(false);
  });
});

describe("resolveMatchOptions", () => {
  it("offers only the choices a player count allows", () => {
    expect(ids(resolveMatchOptions(opts, 1), "map")).toEqual(["solo"]);
    expect(ids(resolveMatchOptions(opts, 2), "map")).toEqual(["duel"]);
    expect(ids(resolveMatchOptions(opts, 6), "map")).toEqual(["big"]);
    expect(ids(resolveMatchOptions(opts, undefined), "map")).toEqual(["solo", "duel", "big", "mid"]);
  });

  it("falls back to the default, then the first offered choice", () => {
    expect(resolveMatchOptions(opts, 4, { map: "duel" }).values.map).toBe("big");
    expect(resolveMatchOptions(opts, 2, { map: "big" }).values.map).toBe("duel");
    expect(resolveMatchOptions(opts, 4, { map: "mid" }).values.map).toBe("mid");
  });

  it("applies when / whenNot against earlier answers", () => {
    expect(ids(resolveMatchOptions(opts, 4, { difficulty: "hard" }), "variant")).toEqual(["a"]);
    expect(ids(resolveMatchOptions(opts, 4, { difficulty: "easy" }), "variant")).toEqual(["a", "b"]);
    expect(ids(resolveMatchOptions(opts, 2, { difficulty: "easy" }), "variant")).toEqual(["a", "b", "c"]);
    expect(ids(resolveMatchOptions(opts, 2, { difficulty: "normal" }), "variant")).toEqual(["a", "b"]);
    expect(ids(resolveMatchOptions(opts, 1, { difficulty: "hard" }), "variant")).toEqual(["a", "c"]);
    expect(resolveMatchOptions(opts, 4, { difficulty: "hard", variant: "b" }).values.variant).toBe("a");
  });

  it("hides a question whose own restrictions fail, keeping its default", () => {
    const r = resolveMatchOptions(opts, 4, { soloStart: "easy" });
    expect(r.visible.map((v) => v.option.fieldName)).not.toContain("soloStart");
    expect(r.values.soloStart).toBe("standard");
    expect(resolveMatchOptions(opts, 1, { soloStart: "easy" }).values.soloStart).toBe("easy");
  });

  it("drops multi-select ids that are no longer offered", () => {
    expect(resolveMatchOptions(opts, 3, { modules: ["x", "y", "z"] }).values.modules).toEqual(["x", "y", "z"]);
    expect(resolveMatchOptions(opts, 6, { difficulty: "hard", modules: ["x", "y", "z"] }).values.modules).toEqual(["x"]);
    expect(resolveMatchOptions(opts, 3).values.modules).toEqual(["x"]);
  });
});

describe("checkMatchOptionRestrictions", () => {
  it("accepts sound options", () => {
    expect(checkMatchOptionRestrictions(opts)).toEqual([]);
  });

  it("flags later or unknown fields and unknown choice ids", () => {
    const bad: SelectablePropertyInfo[] = [
      { fieldName: "a", currentValue: "1", config: { label: "A", choices: [{ id: "1", when: { b: "1" } }] } },
      { fieldName: "b", currentValue: "1", config: { label: "B", whenNot: { a: "nope" }, choices: [{ id: "1" }] } },
    ];
    expect(checkMatchOptionRestrictions(bad)).toEqual([
      'a.1: condition names "b", which is not an option declared earlier',
      'b: "a" has no choice "nope"',
    ]);
  });
});
