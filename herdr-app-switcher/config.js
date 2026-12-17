// The repo switcher's own config file, beside settings.json:
//   ~/.config/herdr-app/repo-switcher.json
// Missing or partly invalid values fall back to the defaults below, and the
// problem is reported in the switcher rather than thrown away silently.

import { appHome, checking, readTextFile, writeTextFile } from "herdr";

export const DEFAULT_SEARCH_DIRS = ["~/git", "~/code", "~/src", "~/Developer"];

// Folders never worth walking into. `.git` itself is the repo marker, not a
// folder to search, so it is handled by the scanner rather than listed here.
export const DEFAULT_IGNORE = [
  "node_modules",
  "bower_components",
  "vendor",
  "target",
  "dist",
  "build",
  "out",
  ".build",
  "venv",
  ".venv",
  "virtualenv",
  "__pycache__",
  ".cache",
  ".local",
  ".npm",
  ".pnpm-store",
  ".bun",
  ".cargo",
  ".rustup",
  ".mise",
  ".docker",
  ".gradle",
  ".m2",
  "Library",
  ".Trash",
  "Applications",
  "Pods",
];

export const DEFAULTS = {
  search_dirs: DEFAULT_SEARCH_DIRS,
  max_depth: 3,
  ignore: DEFAULT_IGNORE,
};

const MAX_DEPTH_LIMIT = 12;

/** Where the config lives. A function, not a constant: `appHome()` is a host call. */
export function configPath() {
  return `${appHome()}/repo-switcher.json`;
}

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

function readDepth(raw, problems) {
  if (raw === undefined) return DEFAULTS.max_depth;
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= MAX_DEPTH_LIMIT) return raw;
  problems.push(`max_depth must be a whole number from 0 to ${MAX_DEPTH_LIMIT}; using ${DEFAULTS.max_depth}.`);
  return DEFAULTS.max_depth;
}

function readSearchDirs(raw, problems) {
  if (raw === undefined) return [...DEFAULTS.search_dirs];
  if (!Array.isArray(raw)) {
    problems.push("search_dirs must be a list; using the defaults.");
    return [...DEFAULTS.search_dirs];
  }
  const out = [];
  for (const entry of raw) {
    if (typeof entry === "string" && entry.trim()) out.push(entry.trim());
    else if (isRecord(entry) && typeof entry.path === "string" && entry.path.trim()) {
      const machine = typeof entry.machine === "string" && entry.machine.trim() ? entry.machine.trim() : null;
      out.push({ machine, path: entry.path.trim() });
    } else problems.push(`search_dirs entry ${JSON.stringify(entry)} is not a path; skipped.`);
  }
  if (!out.length) {
    problems.push("search_dirs is empty; using the defaults.");
    return [...DEFAULTS.search_dirs];
  }
  return out;
}

function readIgnore(raw, problems) {
  if (raw === undefined) return [...DEFAULTS.ignore];
  if (!Array.isArray(raw)) {
    problems.push("ignore must be a list of folder names; using the defaults.");
    return [...DEFAULTS.ignore];
  }
  const names = raw.filter((n) => typeof n === "string" && n.trim()).map((n) => n.trim());
  return names.length ? names : [...DEFAULTS.ignore];
}

function parse(text, problems) {
  const raw = JSON.parse(text);
  if (!isRecord(raw)) throw new Error("the top level must be an object");
  return {
    search_dirs: readSearchDirs(raw.search_dirs, problems),
    max_depth: readDepth(raw.max_depth, problems),
    ignore: readIgnore(raw.ignore, problems),
  };
}

/**
 * Load the config, creating the file with the defaults on first run.
 * `created` tells the caller to say so; `problems` are shown, not swallowed.
 * Never writes during `herdr-app check`.
 */
export async function loadConfig() {
  const path = configPath();
  const problems = [];
  let text = null;
  try {
    text = await readTextFile(path);
  } catch (err) {
    problems.push(`Could not read ${path}: ${message(err)}`);
    return { config: parse(JSON.stringify(DEFAULTS), []), path, problems, created: false };
  }

  if (text === null) {
    const created = JSON.stringify(DEFAULTS, null, 2) + "\n";
    if (!checking()) {
      try {
        await writeTextFile(path, created, null);
      } catch {
        // A race with another copy, or a read-only home: the defaults still work.
      }
    }
    return { config: parse(created, []), path, problems, created: !checking() };
  }

  try {
    return { config: parse(text, problems), path, problems, created: false };
  } catch (err) {
    problems.push(`Could not parse ${path}: ${message(err)}; using the defaults.`);
    return { config: parse(JSON.stringify(DEFAULTS), []), path, problems, created: false };
  }
}

export function message(err) {
  return String(err?.message ?? err);
}
