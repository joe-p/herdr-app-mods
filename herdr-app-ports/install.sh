#!/usr/bin/env bash
# Install the port-forwarding popup as a Herdr app mod.
#
#   ./install.sh                 symlink into the mods dir and bind cmd-shift-f
#   ./install.sh --no-key        symlink only; you add the key yourself
#   PORTS_KEY=cmd-ctrl-p ./install.sh    bind something else
#
# A symlink means edits here reload in the open window, and `git pull` is enough
# to update it. The mod also appears in the command palette as "Forward remote
# ports…", so the key is optional.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
app_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
dest="$app_home/mods/ports"
key="${PORTS_KEY:-cmd-shift-f}"
command="mod.open"
no_key=0

for arg in "$@"; do
  case "$arg" in
    --no-key) no_key=1 ;;
    -h|--help)
      sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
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
if [ ! -f "$here/mod.json" ]; then
  echo "error: $here/mod.json is missing; run this script from the mod checkout." >&2
  exit 1
fi

mkdir -p "$app_home/mods"
if [ -e "$dest" ] && [ ! -L "$dest" ]; then
  echo "error: $dest exists and is not a symlink. Move it aside, then re-run." >&2
  exit 1
fi
ln -sfn "$here" "$dest"
echo "linked $dest -> $here"

if [ "$no_key" -eq 0 ]; then
  if [ -f "$app_home/keys.json" ]; then
    node - "$app_home/keys.json" "$key" "$command" <<'NODE'
const fs = require("fs");
const [file, key, command] = process.argv.slice(2);
const keys = JSON.parse(fs.readFileSync(file, "utf8"));
const global = (keys.global ??= {});
const wanted = { command, args: { name: "ports" } };
const bound = Object.entries(global).find(
  ([, value]) =>
    value === "mod.open:ports" ||
    (value && typeof value === "object" && value.command === "mod.open" && value.args?.name === "ports"),
);
if (bound) {
  console.log(`already bound: ${bound[0]} -> mod.open:ports`);
} else if (global[key] !== undefined) {
  console.log(`left ${key} alone: it is already bound. Set PORTS_KEY to use another key.`);
} else {
  global[key] = wanted;
  fs.writeFileSync(file, `${JSON.stringify(keys, null, 2)}\n`);
  console.log(`bound ${key} -> mod.open:ports`);
}
NODE
  else
    echo "no keys.json yet; bind a key to {\"command\":\"mod.open\",\"args\":{\"name\":\"ports\"}}"
  fi
fi

herdr-app check "$dest"
echo "done. Press $key to forward ports, or use the command palette: \"Forward remote ports…\"."
