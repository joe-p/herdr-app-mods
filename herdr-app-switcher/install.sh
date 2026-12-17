#!/usr/bin/env bash
# Install the repo switcher as a Herdr app mod.
#
#   ./install.sh            symlink this folder into the mods dir and bind cmd-shift-o
#   ./install.sh --no-key   symlink only; you add the key yourself
#   REPO_SWITCHER_KEY=ctrl+shift+r ./install.sh    bind something else
#
# A symlink means edits here reload in the open window, and `git pull` is enough
# to update it.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
app_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
dest="$app_home/mods/repo-switcher"
key="${REPO_SWITCHER_KEY:-cmd-shift-o}"
command="mod.open:repo-switcher"

if ! command -v herdr-app >/dev/null 2>&1; then
  echo "error: herdr-app is not on PATH; install the Herdr app first." >&2
  exit 1
fi
if [ ! -d "$app_home" ]; then
  echo "error: $app_home does not exist; start Herdr once so it writes its config." >&2
  exit 1
fi

mkdir -p "$app_home/mods"
if [ -e "$dest" ] && [ ! -L "$dest" ]; then
  echo "error: $dest exists and is not a symlink. Move it aside, then re-run." >&2
  exit 1
fi
ln -sfn "$here" "$dest"
echo "linked $dest -> $here"

if [ "${1:-}" != "--no-key" ] && [ -f "$app_home/keys.json" ]; then
  node -e '
    const fs = require("fs");
    const [file, key, command] = process.argv.slice(1);
    const keys = JSON.parse(fs.readFileSync(file, "utf8"));
    const global = (keys.global ??= {});
    const bound = Object.entries(global).find(([, v]) => v === command);
    if (bound) {
      console.log(`already bound: ${bound[0]} -> ${command}`);
    } else if (global[key]) {
      console.log(`left ${key} alone: it is bound to ${global[key]}`);
    } else {
      global[key] = command;
      fs.writeFileSync(file, JSON.stringify(keys, null, 2) + "\n");
      console.log(`bound ${key} -> ${command}`);
    }
  ' "$app_home/keys.json" "$key" "$command"
fi

herdr-app check "$dest"
echo "done. Press the key (or use the command palette: \"Switch to repo…\")."
