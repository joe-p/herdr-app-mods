# Herdr port forwarding

A Herdr mod: pick listening ports on an ssh machine and forward them to the
same ports on the computer running Herdr.

- **See what is listening** — the popup scans the chosen remote machine and
  lists its listening TCP ports with the process and bind address where the
  remote tools report them.
- **Pick one or several** — click ports to tick them, then forward all at once.
  Each one becomes `127.0.0.1:<port>` here and `localhost:<port>` there.
- **Or type a port** — `8080` forwards the same port on both ends;
  `3000:8080` forwards host port `3000` to remote port `8080`.
- **Manage live forwards** — active tunnels are listed at the top with a stop
  button. They keep running when the popup closes and show up again the next
  time it opens.
- **Read-only until you forward** — scanning runs `lsof`, `ss`, `/proc/net/tcp`
  or `netstat` on the remote machine; nothing is installed or configured there,
  and ssh runs on this computer with your ssh config and keys.

## Requirements

- At least one ssh machine added to Herdr (`hc machine add <host>`, or Settings
  → Machines). Machines reached through a custom command (`via`, such as
  `fly ssh console`) are shown but cannot be forwarded by this mod; plain ssh
  targets are needed.
- Non-interactive ssh auth from this computer to the machine. Forwards run with
  `BatchMode=yes`, so a password or key-passphrase prompt fails instead of
  hanging silently. If a machine needs a login, run `hc machine login <name>`
  first.

## Install

From the checkout:

```sh
./install.sh             # symlink into ~/.config/herdr-app/mods/ports + cmd-shift-f
./install.sh --no-key    # ...without touching keys.json
PORTS_KEY=cmd-ctrl-p ./install.sh
```

Alternatively clone the repo straight into `~/.config/herdr-app/mods/ports`
(the folder name `ports` is the mod name the palette entry opens), then run
`install.sh` from there. The installer symlinks this checkout into the mods
folder, so Herdr hot-reloads edits and `git pull` updates the mod. The key is
bound as `{"command":"mod.open","args":{"name":"ports"}}`.

The command palette has *Forward remote ports…* even without a key.

## Use

- **Machines** — the pills across the top list your ssh machines. The popup
  opens on the machine of the space you are in when that is a remote machine,
  otherwise on the last machine you picked. A dot shows whether Herdr currently
  sees the machine connected, connecting or unreachable.
- **Listening ports** — pick a machine and wait for the scan. Click a row to
  tick it; the button below says how many are selected. **↻** (or `ctrl+r`)
  rescans now, and the list refreshes every few seconds while the popup is open.
- **Manual port** — type into the bottom field and press Enter or **Forward**:
  `3000` means remote `3000` → `localhost:3000`; `3001:3000` means host port
  `3001` → remote `3000`.
- **Active forwards** — the **ACTIVE** section lists every live forward across
  all machines. **×** stops it and removes its hidden terminal. A port that is
  already forwarded also shows a green check and a stop button in the port list.
- **Errors** — if ssh exits immediately (host port taken, auth refused, host key
  changed, connection timed out), the popup shows the last lines ssh wrote.
- **Esc** closes the popup; forwards stay alive. `ctrl+r` rescans.

## How it works

Each forward is a hidden Herdr core terminal running:

```sh
ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes -o ConnectTimeout=8 \
    -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
    -L 127.0.0.1:<host port>:localhost:<remote port> <ssh target>
```

The terminal carries `herdr-ports=<machine>`, `herdr-ports-local=<port>` and
`herdr-ports-remote=<port>` labels, so the popup finds live tunnels from
Herdr's live terminal list even after a restart. Closing the popup does not
touch them; stopping one kills and removes its terminal. The ssh process has no
parent terminal and no Herdr pane, so it lives in herdr-core independently of
the popup.

Port discovery sends one shell script to the remote machine through
`hc exec --on <machine>`:

- macOS: `lsof -nP -iTCP -sTCP:LISTEN -Fpcn`, falling back to `netstat`.
- Linux: `ss -ltnp`, falling back to `/proc/net/tcp` and `/proc/net/tcp6`, then
  `lsof`, then `netstat`.

## Limits

- **Host port collisions** — if something on this computer already listens on
  the chosen host port, ssh fails and the error appears in the popup. Use
  `local:remote` in the manual field to choose another host port.
- **Remote address** — forwards connect to `localhost:<port>` on the remote
  side. A service bound only to one specific non-loopback address may not be
  reachable this way; bind it to loopback or all interfaces.
- **Permissions** — without root, the remote listener tool may omit process
  names and pids (ports are still listed).
- **Unix remotes** — the scan uses `sh`; a machine without a Unix shell cannot
  be scanned. Manual forwards still work whenever plain ssh works.
- **Custom-command machines** (`via`) are not supported, because there is no
  plain ssh destination to hand `-L` to.
- **Only live forwards are listed** — if ssh exits on its own (for example a
  dropped network), its row disappears; nothing is retried automatically.
- **No reverse forwards or SOCKS** — only local remote-port forwarding.

## Develop

```sh
bun test                 # scan parsers, ssh arguments, labels
herdr-app check .        # validates mod.json + main.js
./install.sh             # re-apply symlink and key after edits
```

`lib.js` is dependency-free so it stays testable under plain `bun test`;
`ports.js` and `main.js` touch the Herdr runtime.
