// Where the repos are. Walks each configured search dir (locally, or on another
// hc machine) down to the configured depth, and stops at anything holding a
// `.git` entry: that folder is a repo, whatever is inside it is its business.

import { platform } from "os";
import { exec, home, machines } from "herdr";
import { baseOf, expandHome, expandSearchDir, outermostRepos, parentOf, relativeTo } from "./paths.js";
import { walkRepos } from "./walk.js";

// `find` does the walk on macOS and Linux, where it is fast, gives a proper
// error for a folder that is missing, and reaches anywhere on disk — the mod's
// own `fs` reads are held to the home folder. Windows has no `find`, so there
// the walk below does the work instead.
const HAS_FIND = platform() !== "windows";

// A backstop, not a setting: a config pointed at a whole home folder must not
// be able to hang the window, and a silent cap would look like a complete list.
const MAX_REPOS = 20000;

async function resolveHome(machine, cache) {
  if (cache.has(machine)) return cache.get(machine);
  let resolved;
  if (!machine) resolved = home();
  else {
    const r = await exec("sh", ["-c", 'printf %s "$HOME"'], { on: machine, timeout: 20000 });
    resolved = r.stdout.trim();
    if (!resolved) throw new Error(`could not read $HOME on ${machine}`);
  }
  cache.set(machine, resolved);
  return resolved;
}

/** Repos under `root`, via `find` (here or on `machine`). */
async function findRepos(root, machine, maxDepth) {
  const args = [root, "-maxdepth", String(maxDepth + 1), "-name", ".git", "-print"];
  const r = await exec("find", args, machine ? { on: machine, timeout: 120000 } : { timeout: 120000 });
  if (r.code !== 0) {
    const first = (r.stderr || "find failed").trim().split("\n")[0];
    // find names the folder it could not enter; the label already says it.
    if (/no such file or directory/i.test(first)) throw new Error("no such folder");
    throw new Error(first);
  }
  const out = [];
  for (const line of r.stdout.split("\n")) {
    const found = line.trim().replace(/\/+$/, "");
    if (found.endsWith("/.git")) out.push(found.slice(0, -"/.git".length));
  }
  return out;
}

function ignoredRelative(path, root, ignore) {
  return relativeTo(path, root).split("/").some((part) => ignore.has(part));
}

/**
 * Scan every configured search dir.
 * Resolves with `{ repos, problems, homes, truncated }`. A folder that cannot be
 * reached is a problem shown in the UI, not a failed scan.
 */
export async function scanRepos(config) {
  const problems = [];
  const ignore = new Set(config.ignore);
  const budget = { dirs: 0, truncated: false };
  const homes = new Map();
  const connected = machines()
    .filter((m) => m.name && m.layout === "ready")
    .map((m) => m.name);
  const entries = [];
  for (const raw of config.search_dirs) {
    const expanded = expandSearchDir(raw, connected);
    entries.push(...expanded.entries);
    problems.push(...expanded.problems);
  }

  const repos = [];
  const seen = new Set();
  const collect = (path, machine, entry, root, userHome) => {
    const key = `${machine ?? ""}\u0000${path}`;
    if (seen.has(key) || repos.length >= MAX_REPOS) return;
    seen.add(key);
    const rel = relativeTo(path, root);
    const parent = parentOf(rel);
    repos.push({
      key,
      path,
      machine,
      dir: entry.label,
      rel,
      name: baseOf(path),
      where: parent ? `${entry.label}/${parent}` : entry.label,
      home: userHome,
    });
  };

  await Promise.all(
    entries.map(async (entry) => {
      let userHome;
      try {
        userHome = await resolveHome(entry.machine, homes);
      } catch (err) {
        problems.push(`${entry.label}: ${err?.message ?? err}`);
        return;
      }
      const root = expandHome(entry.path, userHome);
      try {
        // A remote space's folder can only be read through `find`, so only the
        // local Windows case falls back to the walk.
        const found =
          entry.machine || HAS_FIND
            ? await findRepos(root, entry.machine, config.max_depth)
            : await walkRepos(root, config.max_depth, ignore, budget);
        for (const path of found) {
          if (ignore.size && ignoredRelative(path, root, ignore)) continue;
          collect(path, entry.machine, entry, root, userHome);
        }
      } catch (err) {
        problems.push(`${entry.label}: ${err?.message ?? err}`);
      }
    }),
  );

  const outermost = outermostRepos(repos);

  if (budget.truncated) {
    problems.push("The folder walk hit its limit; lower max_depth or narrow search_dirs.");
  } else if (outermost.length >= MAX_REPOS) {
    problems.push(`Stopped after ${MAX_REPOS} repos; narrow search_dirs.`);
  }

  outermost.sort(
    (a, b) => a.name.localeCompare(b.name) || a.where.localeCompare(b.where) || a.path.localeCompare(b.path),
  );
  return { repos: outermost, problems, homes, truncated: budget.truncated };
}
