import { describe, expect, test } from "bun:test";
import { matchesNameOnly, matchTerm, rank } from "./fuzzy.js";

describe("matchTerm", () => {
  test("matches a subsequence and reports positions", () => {
    const m = matchTerm("has", "herdr-app-switcher");
    expect(m).not.toBeNull();
    expect(m.positions.map((i) => "herdr-app-switcher"[i]).join("")).toBe("has");
  });

  test("requires the characters in order", () => {
    expect(matchTerm("sah", "herdr-app-switcher")).toBeNull();
    expect(matchTerm("switcherr", "herdr-app-switcher")).toBeNull();
  });

  test("is case-insensitive", () => {
    const m = matchTerm("HERDR", "herdr-app-switcher");
    expect(m).not.toBeNull();
    expect(m.positions[0]).toBe(0);
  });

  test("an empty term matches everything", () => {
    expect(matchTerm("", "anything")).toEqual({ score: 0, positions: [] });
  });

  test("prefers a word start over a mid-word hit", () => {
    const boundary = matchTerm("sw", "herdr-app-switcher");
    const mid = matchTerm("sw", "aswan");
    expect(boundary.score).toBeGreaterThan(mid.score);
  });

  test("prefers the tightest window", () => {
    const tight = matchTerm("app", "app-switcher");
    const loose = matchTerm("app", "a-p-p-switcher");
    expect(tight.score).toBeGreaterThan(loose.score);
  });

  test("camelCase starts earn a bonus", () => {
    expect(matchTerm("as", "appSwitcher").score).toBeGreaterThan(matchTerm("as", "appswitcher").score);
  });

  test("an exact substring beats a scattered match", () => {
    expect(matchTerm("switch", "app-switcher").score).toBeGreaterThan(matchTerm("switch", "s-w-i-t-c-h-x").score);
  });
});

describe("rank", () => {
  const repo = (name, path) => ({ name, path });

  test("an empty query keeps every repo with no highlights", () => {
    expect(rank("   ", "herdr", "joe-p/herdr")).toEqual({ score: 0, highlights: [] });
  });

  test("returns null when a term matches neither name nor path", () => {
    expect(rank("zzz", "herdr", "joe-p/herdr")).toBeNull();
  });

  test("a term may match through the path alone", () => {
    expect(rank("joe-p", "herdr", "joe-p/herdr")).not.toBeNull();
    expect(matchesNameOnly("joe-p", "herdr")).toBe(false);
  });

  test("a name hit outranks a path hit of the same term", () => {
    const nameHit = rank("herdr", "herdr", "joe-p/herdr");
    const pathOnly = rank("herdr", "widget", "joe-p/herdr");
    expect(nameHit.score).toBeGreaterThan(pathOnly.score);
  });

  test("terms may land in different places", () => {
    const m = rank("joe switcher", "herdr-app-switcher", "joe-p/herdr-app-switcher");
    expect(m).not.toBeNull();
    // "joe" only matches the path, so it contributes no highlight in the name.
    expect(m.highlights.length).toBe("switcher".length);
  });

  test("all terms must match", () => {
    expect(rank("joe zzz", "herdr", "joe-p/herdr")).toBeNull();
  });

  test("highlights are sorted and unique", () => {
    const m = rank("her her", "herdr", "joe-p/herdr");
    const sorted = [...new Set(m.highlights)].sort((a, b) => a - b);
    expect(m.highlights).toEqual(sorted);
  });

  test("orders a short exact name above a long nested path", () => {
    const near = rank("switcher", "switcher", "code/switcher");
    const far = rank("switcher", "switcher", "code/a/b/c/d/switcher-old-thing-extra-long");
    expect(near.score).toBeGreaterThan(far.score);
  });
});
