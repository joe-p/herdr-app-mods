// The fallback walk for platforms without `find` (Windows). Uses only
// fs/promises, so it is tested outside Herdr with `bun test`.

import * as fs from "fs/promises";
import { joinPath } from "./paths.js";

// A backstop, not a setting: a config pointed at a whole home folder must not
// be able to hang the window, and a silent cap would look like a complete list.
export const MAX_DIRS = 100000;

/**
 * Repos under `root`, down to `maxDepth` folders below it (the search dir itself
 * is depth 0). A folder holding `.git` — a directory, or the file a worktree and
 * a submodule have — is a repo, and the walk does not go inside it. Ignored
 * folder names are skipped, and symlinks are not followed, so no loop can trap it.
 */
export async function walkRepos(root, maxDepth, ignore, budget = { dirs: 0, truncated: false }) {
  const out = [];
  const stack = [[root, 0]];
  while (stack.length) {
    const [dir, depth] = stack.pop();
    if (budget.dirs >= MAX_DIRS) {
      budget.truncated = true;
      return out;
    }
    budget.dirs++;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      // A search dir that cannot be read is worth saying out loud; a subtree that
      // cannot (permissions, a race with a delete) is not.
      if (depth === 0) throw err;
      continue;
    }
    if (entries.some((e) => e.name === ".git")) {
      out.push(dir);
      continue;
    }
    if (depth >= maxDepth) continue;
    for (const entry of entries) {
      if (!entry.isDirectory() || ignore.has(entry.name)) continue;
      stack.push([joinPath(dir, entry.name), depth + 1]);
    }
  }
  return out;
}
