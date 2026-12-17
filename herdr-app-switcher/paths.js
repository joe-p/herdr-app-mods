// Paths, and which space already shows a repo. Pure: no host calls, so the
// matching rules can be tested outside Herdr (`bun test`).

/** `~` and `~/...` against a known home. Other paths are returned unchanged. */
export function expandHome(path, userHome) {
  if (path === "~") return userHome;
  if (path.startsWith("~/")) return userHome + path.slice(1);
  return path;
}

/** Comparable form of a folder: home expanded and trailing slashes dropped.
 *  Herdr may report a space's folder as "~", "" (that machine's home) or an
 *  absolute path, so all three have to land on the same string. */
export function normalizeFolder(folder, machine, homes) {
  const base = homes?.get(machine ?? null);
  if (!folder) return base ?? "";
  const abs = base ? expandHome(folder, base) : folder;
  return abs.length > 1 ? abs.replace(/\/+$/, "") : abs;
}

/** The space already showing this repo, if any. */
export function spaceForRepo(repo, spaces, homes) {
  const want = normalizeFolder(repo.path, repo.machine, homes);
  if (!want) return null;
  return (
    spaces.find(
      (s) =>
        (s.machine ?? null) === (repo.machine ?? null) &&
        normalizeFolder(s.folder, s.machine ?? null, homes) === want,
    ) ?? null
  );
}

/** `*` in a search dir's machine slot: every machine, this one included. */
export const ANY_MACHINE = "*";

/** The machine/path split of "vps:~/code". A Windows drive ("C:/code") and a
 *  colon inside a home path ("~/a:b") are paths, not machines. */
function splitMachine(entry) {
  const at = entry.indexOf(":");
  if (at > 0 && !entry.startsWith("~/") && !/^[A-Za-z]:[\\/]/.test(entry)) {
    return { machine: entry.slice(0, at), path: entry.slice(at + 1) };
  }
  return { machine: null, path: entry };
}

/**
 * One configured search dir as concrete `{ machine, path, label }` entries, one
 * per machine it names: `*:~/git` is this machine plus every one of
 * `knownMachines`. Anything unusable is reported in `problems`, not thrown, so
 * a bad entry costs its own results and nothing else.
 */
export function expandSearchDir(entry, knownMachines = []) {
  const problems = [];
  const entries = [];
  let machine;
  let path;
  let label;

  if (typeof entry === "string") {
    label = entry;
    ({ machine, path } = splitMachine(entry));
  } else {
    machine = entry?.machine ?? null;
    path = entry?.path ?? "";
    label = machine ? `${machine}:${path}` : path;
  }

  if (!path) {
    problems.push(
      machine
        ? `search_dirs entry "${label}" has a machine but no path; skipped.`
        : `search_dirs entry "${label}" has no path; skipped.`,
    );
    return { entries, problems };
  }

  if (machine === ANY_MACHINE) {
    if (!knownMachines.length) {
      problems.push(`search_dirs entry "${label}": no other machines are connected, so this one is searched alone.`);
    }
    // This machine's label is the bare path, which is what it is: the machine
    // column is empty for it, and the others read "vps:~/git".
    entries.push({ machine: null, path, label: path });
    for (const name of knownMachines) entries.push({ machine: name, path, label: `${name}:${path}` });
    return { entries, problems };
  }

  if (machine && !knownMachines.includes(machine)) {
    problems.push(`search_dirs entry "${label}": no connected machine named "${machine}".`);
    return { entries, problems };
  }

  entries.push({ machine, path, label });
  return { entries, problems };
}

export const joinPath = (dir, name) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);

/** The part of `rel` before its last slash ("" when it has none). */
export const parentOf = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");

/** The enclosing folder ("" for a bare name, "/" at the top). */
export function parentPath(path) {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  const at = trimmed.lastIndexOf("/");
  if (at < 0) return "";
  if (at === 0) return "/";
  return trimmed.slice(0, at);
}

/** The last segment of a path, ignoring trailing slashes. */
export function baseOf(path) {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  const at = trimmed.lastIndexOf("/");
  return at < 0 ? trimmed : trimmed.slice(at + 1) || "/";
}

/** `path` relative to `root` ("" when it is the root itself). */
export function relativeTo(path, root) {
  if (path === root) return "";
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** "~/code/x" for a path under home, otherwise unchanged. */
export function shortenHome(path, userHome) {
  if (!userHome) return path;
  if (path === userHome) return "~";
  if (path.startsWith(userHome.endsWith("/") ? userHome : `${userHome}/`)) return `~${path.slice(userHome.length)}`;
  return path;
}

/**
 * Drop repos nested inside another repo: a repo is a leaf, so a vendored or
 * nested checkout is not listed a second time. `find` reports those; the walk
 * stops at the outer one, and this keeps both paths agreeing.
 */
export function outermostRepos(repos) {
  const keys = new Set(repos.map((r) => r.key));
  const nested = new Set();
  for (const repo of repos) {
    let dir = parentPath(repo.path);
    while (dir) {
      if (keys.has(`${repo.machine ?? ""}\u0000${dir}`)) {
        nested.add(repo.key);
        break;
      }
      const next = parentPath(dir);
      if (next === dir) break;
      dir = next;
    }
  }
  return nested.size ? repos.filter((r) => !nested.has(r.key)) : repos;
}
