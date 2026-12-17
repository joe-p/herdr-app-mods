#!/usr/bin/env bash
# Install all three Herdr app mods from this repo.
#
# Each subdirectory is symlinked into the Herdr mods folder, so edits reload in
# the open window and `git pull` updates them:
#
#   herdr-app-gh       -> ~/.config/herdr-app/mods/gh-prs
#   herdr-app-ports    -> ~/.config/herdr-app/mods/ports
#   herdr-app-switcher -> ~/.config/herdr-app/mods/repo-switcher
#
#   ./install.sh                 install all, bind keys, add the hidden gh panel
#   ./install.sh --no-key        ...without touching keys.json
#   ./install.sh --no-layout     ...without touching layouts/main.json
#
# Overrides:
#   HERDR_APP_HOME=... GH_PRS_KEY=... GH_PRS_LAYOUT=...
#   PORTS_KEY=... REPO_SWITCHER_KEY=...
#
# Re-run after pulling changes; it is idempotent.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
app_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
mods_dir="$app_home/mods"
gh_key="${GH_PRS_KEY:-cmd-shift-g}"
ports_key="${PORTS_KEY:-cmd-shift-f}"
switcher_key="${REPO_SWITCHER_KEY:-cmd-shift-o}"
layout_name="${GH_PRS_LAYOUT:-main}"
no_key=0
no_layout=0

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
}

for arg in "$@"; do
  case "$arg" in
    --no-key) no_key=1 ;;
    --no-layout) no_layout=1 ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

if ! command -v herdr-app >/dev/null 2>&1; then
  echo "error: herdr-app is not on PATH; install the Herdr app first." >&2
  exit 1
fi
if [ ! -d "$app_home" ]; then
  echo "error: $app_home does not exist; start Herdr once so it writes its config." >&2
  exit 1
fi
if [ "$no_key" -eq 0 ] || [ "$no_layout" -eq 0 ]; then
  if ! command -v node >/dev/null 2>&1; then
    echo "error: node is required to update the layout and keymap." >&2
    exit 1
  fi
fi

# Preflight: every mod must be present and no destination may be a real folder.
declare -a sources=(herdr-app-gh herdr-app-ports herdr-app-switcher)
declare -a names=(gh-prs ports repo-switcher)
for i in "${!sources[@]}"; do
  src="$root/${sources[$i]}"
  dest="$mods_dir/${names[$i]}"
  if [ ! -f "$src/mod.json" ]; then
    echo "error: $src/mod.json is missing; run this script from the repo checkout." >&2
    exit 1
  fi
  if [ -e "$dest" ] && [ ! -L "$dest" ]; then
    echo "error: $dest exists and is not a symlink. Move it aside, then re-run." >&2
    exit 1
  fi
done

layout_file="$app_home/layouts/$layout_name.json"
if [ "$no_layout" -eq 0 ] && [ ! -f "$layout_file" ]; then
  echo "error: $layout_file does not exist. Set GH_PRS_LAYOUT, or use --no-layout." >&2
  exit 1
fi

mkdir -p "$mods_dir"
for i in "${!sources[@]}"; do
  src="$root/${sources[$i]}"
  dest="$mods_dir/${names[$i]}"
  ln -sfn "$src" "$dest"
  echo "linked $dest -> $src"
done

gh_mod="gh-prs"
gh_node_id="$gh_mod"
if [ "$no_layout" -eq 0 ]; then
  gh_node_id="$(node - "$layout_file" "$gh_mod" <<'NODE'
const fs = require("fs");
const file = process.argv[2];
const mod = process.argv[3];
const root = JSON.parse(fs.readFileSync(file, "utf8"));

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  for (const child of node.children ?? []) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return null;
}
function findMod(node) {
  return find(node, (candidate) => candidate.content?.mod === mod);
}

const existing = findMod(root);
if (existing) {
  console.log(existing.id || mod);
  process.exit(0);
}

const workBody =
  find(root, (node) => node.id === "work-body") ??
  find(
    root,
    (node) =>
      node.type === "row" &&
      Array.isArray(node.children) &&
      node.children.some((child) => child.id === "panel"),
  );
if (!workBody || !Array.isArray(workBody.children)) {
  console.error(
    `Could not find a row with the right panel (id "panel") in ${file}. ` +
      `Add the ${mod} block by hand, or re-run with --no-layout.`,
  );
  process.exit(2);
}

const panelAt = workBody.children.findIndex((child) => child.id === "panel");
const block = {
  id: mod,
  type: "block",
  hidden: true,
  size: { px: 368 },
  min: 280,
  max: 900,
  content: { mod },
};
if (panelAt >= 0) workBody.children.splice(panelAt + 1, 0, block);
else workBody.children.push(block);

const backup = `${file}.bak-${mod}`;
if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
const temporary = `${file}.tmp-${mod}`;
fs.writeFileSync(temporary, `${JSON.stringify(root, null, 2)}\n`);
fs.renameSync(temporary, file);
console.log(block.id);
NODE
)"
  echo "layout block \"$gh_node_id\" in $layout_file (hidden; the key shows it)"
else
  echo "skipped the layout; assuming a layout block with id \"$gh_node_id\""
fi

if [ "$no_key" -eq 0 ]; then
  if [ -f "$app_home/keys.json" ]; then
    node - "$app_home/keys.json" "$gh_key" "$ports_key" "$switcher_key" "$gh_node_id" <<'NODE'
const fs = require("fs");
const [file, ghKey, portsKey, switcherKey, ghId] = process.argv.slice(2);
const keys = JSON.parse(fs.readFileSync(file, "utf8"));
const global = (keys.global ??= {});
let changed = false;

function bindOnce(key, wanted, matches, label) {
  const bound = Object.entries(global).find(([, value]) => matches(value));
  if (bound) {
    console.log(`already bound: ${bound[0]} -> ${label}`);
    return;
  }
  if (global[key] !== undefined) {
    console.log(
      `left ${key} alone: it is already bound. Use the matching *_KEY env var to pick another key.`,
    );
    return;
  }
  global[key] = wanted;
  changed = true;
  console.log(`bound ${key} -> ${label}`);
}

bindOnce(
  ghKey,
  { command: "layout.toggle", args: { id: ghId } },
  (v) => v && typeof v === "object" && v.command === "layout.toggle" && v.args?.id === ghId,
  `layout.toggle ${ghId}`,
);

bindOnce(
  portsKey,
  { command: "mod.open", args: { name: "ports" } },
  (v) =>
    v === "mod.open:ports" ||
    (v && typeof v === "object" && v.command === "mod.open" && v.args?.name === "ports"),
  "mod.open:ports",
);

bindOnce(
  switcherKey,
  "mod.open:repo-switcher",
  (v) =>
    v === "mod.open:repo-switcher" ||
    (v &&
      typeof v === "object" &&
      v.command === "mod.open" &&
      v.args?.name === "repo-switcher"),
  "mod.open:repo-switcher",
);

if (changed) {
  fs.writeFileSync(file, `${JSON.stringify(keys, null, 2)}\n`);
}
NODE
  else
    echo "no keys.json yet; bind these keys by hand:"
    echo "  $gh_key -> {\"command\":\"layout.toggle\",\"args\":{\"id\":\"$gh_node_id\"}}"
    echo "  $ports_key -> {\"command\":\"mod.open\",\"args\":{\"name\":\"ports\"}}"
    echo "  $switcher_key -> \"mod.open:repo-switcher\""
  fi
fi

for name in "${names[@]}"; do
  herdr-app check "$mods_dir/$name"
done
echo "done. Keys: $gh_key (GitHub panel), $ports_key (port forwarding), $switcher_key (repo switcher)."
