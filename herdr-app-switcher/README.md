# Herdr repo switcher

A Herdr mod: one keystroke, type a few letters, land in the right git repo —
on this machine or on any machine `hc` is connected to.

- **Fuzzy find** every repo under your search dirs (`p17` finds `project-17`).
- **Reuses a space** if one already shows that folder, otherwise creates one.
- **Local and remote** — a search dir can point at another machine, or at all of
  them at once (`*:~/git`).
- **Recent first** — repos you switched to move to the top.
- **Read-only** — it never touches the repos themselves.

## Install

```sh
./install.sh            # symlink into ~/.config/herdr-app/mods + bind cmd-shift-o
./install.sh --no-key   # ...without touching your keymap
REPO_SWITCHER_KEY=cmd-ctrl-r ./install.sh
```

The mod also appears in the command palette as *Switch to repo…*, so a key
binding is optional. Re-run `install.sh` after pulling changes (it is
idempotent); while the app is running, edits reload on save.

## Configure

`~/.config/herdr-app/repo-switcher.json` — created with defaults on first run:

```json
{
  "search_dirs": ["~/git", "~/code", "~/src", "~/Developer"],
  "max_depth": 3,
  "ignore": ["node_modules", "vendor", "dist", "build", "target", ".venv", "Library", ".Trash"]
}
```

**`search_dirs`** — folders to search. A bare path means this machine; to search
another, use `machine:path`:

```json
"search_dirs": ["~/git", "vps-dev:~/code", "mini:~/src"]
```

Machine names are the ones in Herdr's *Add machine* list, and `~` is that
machine's home. Paths may also be `{ "machine": "vps-dev", "path": "~/code" }`.

**`*` as the machine** searches every machine, this one included, so
`"*:~/git"` is `~/git` here plus `~/git` on each connected machine — and
`{ "machine": "*", "path": "~/git" }` means the same. Only machines connected
right now are searched; when there are none, the entry covers this machine and
the list says so.

**`max_depth`** — how many levels *below* each search dir to look, so `3`
(and a `~/git` search dir) finds `~/git/a/b/c` but not `~/git/a/b/c/d`.
`0` means only the search dirs themselves. Range 0–12.

**`ignore`** — folder names never descended into, matched at any level.

Bad values are not fatal: the mod falls back to the default for that field and
shows what it corrected under the list.

## How it behaves

- `↑`/`↓` or `ctrl+n`/`ctrl+p` move, `Enter` opens, `Esc` closes,
  `ctrl+r` rescans, the wheel scrolls.
- Rows show the repo name with its parent folder (`personal/project-17`) and
  the machine; a dimmed **open** badge means a space already shows that folder. `Enter` there focuses that space instead of
  creating a second one.
- A repo nested inside another is not listed twice — the outer checkout wins,
  since whatever the inner one is, it is the outer repo's business.
- Results are cached per config for the session; `ctrl+r` picks up new clones.

## Limits

- Scanning uses `find`, so it is fast and unsandboxed on macOS and Linux, but
  sees nothing outside the home folder on Windows (where it falls back to a
  JS walk). Symlinks are never followed.
- A search dir that does not exist on the target machine is reported under the
  list rather than failing the scan.

## Develop

```sh
bun test              # fuzzy, path and nested-repo unit tests
herdr-app check .     # validates mod.json + main.js
```

`fuzzy.js`, `paths.js` and `walk.js` are dependency-free so they stay testable
under plain `bun test`; `scan.js` and `main.js` touch the Herdr runtime.
