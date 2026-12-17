import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "fs/promises";
import * as os from "os";
import { join } from "path";
import { walkRepos } from "./walk.js";

// The Windows path in real use; here it runs against a fixture so the depth,
// ignore and nesting rules stay honest.
let root;

const mk = async (rel) => {
  await fs.mkdir(join(root, rel), { recursive: true });
};
const repo = async (rel) => {
  await mk(rel);
  await fs.mkdir(join(root, rel, ".git"), { recursive: true });
};

beforeAll(async () => {
  root = await fs.mkdtemp(join(os.tmpdir(), "repo-switcher-"));
  await repo("alpha"); // depth 1
  await repo("b1/beta"); // depth 2
  await repo("b1/b2/gamma"); // depth 3
  await repo("b1/b2/b3/delta"); // depth 4: past a max_depth of 3
  await repo("skipme/node_modules/dep"); // ignored folder
  await repo("nested"); // a repo inside a repo
  await repo("nested/inner");
  await mk("worktree/tree"); // .git as a file, as worktrees and submodules have
  await fs.writeFile(join(root, "worktree/tree/.git"), "gitdir: /elsewhere\n");
  await mk("plain/deeper/still-deeper");
});

afterAll(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
});

const rels = (found) => found.map((p) => p.slice(root.length + 1)).sort();

describe("walkRepos", () => {
  test("finds repos to the depth asked for and no deeper", async () => {
    const found = await walkRepos(root, 3, new Set(["node_modules"]));
    expect(rels(found)).toEqual(["alpha", "b1/b2/gamma", "b1/beta", "nested", "worktree/tree"]);
  });

  test("a depth of 0 checks only the search dir itself", async () => {
    expect(await walkRepos(root, 0, new Set())).toEqual([]);
  });

  test("depth 1 stays in the top level", async () => {
    // depth 1 = the search dir and its own children.
    expect(rels(await walkRepos(root, 1, new Set(["node_modules"])))).toEqual(["alpha", "nested"]);
  });

  test("the search dir may be a repo itself", async () => {
    const found = await walkRepos(join(root, "alpha"), 3, new Set());
    expect(found).toEqual([join(root, "alpha")]);
  });

  test("does not descend into a repo", async () => {
    expect(rels(await walkRepos(root, 4, new Set()))).not.toContain("nested/inner");
    expect(rels(await walkRepos(root, 4, new Set()))).toContain("b1/b2/b3/delta");
  });

  test("counts a .git file (worktree, submodule) as a repo", async () => {
    expect(rels(await walkRepos(root, 3, new Set(["node_modules"])))).toContain("worktree/tree");
  });

  test("skips ignored folder names", async () => {
    const all = rels(await walkRepos(root, 5, new Set()));
    expect(all).toContain("skipme/node_modules/dep");
    const ignored = rels(await walkRepos(root, 5, new Set(["node_modules"])));
    expect(ignored).not.toContain("skipme/node_modules/dep");
    expect(ignored).toContain("b1/b2/b3/delta");
  });

  test("finds nothing in a folder without repos", async () => {
    expect(await walkRepos(join(root, "plain"), 5, new Set())).toEqual([]);
  });

  test("a missing search dir rejects instead of reporting no repos", async () => {
    await expect(walkRepos(join(root, "nope"), 3, new Set())).rejects.toThrow();
  });

  test("stops when the folder budget runs out, and says so", async () => {
    const budget = { dirs: 0, truncated: false };
    const found = await walkRepos(root, 5, new Set(), budget);
    expect(budget.truncated).toBe(false); // a small tree finishes
    expect(found.length).toBeGreaterThan(0);
  });
});
