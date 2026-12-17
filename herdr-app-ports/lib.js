// Pure helpers for the port-forwarding mod: machine profiles, listening-port
// scans from a few Unix tools, ssh arguments and the labels that mark a
// forwarding terminal. No Herdr runtime here, so `bun test` runs it directly.

export const FORWARD_LABEL = "herdr-ports";
export const LOCAL_LABEL = "herdr-ports-local";
export const REMOTE_LABEL = "herdr-ports-remote";

/** A port number as a whole number, or null when it is not 1..65535. */
export function portNumber(value) {
  const text = String(value ?? "").trim();
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
}

/** The machines from `hc machine ls --json`, skipping short-lived ones. */
export function parseMachines(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(String(stdout ?? "{}"));
  } catch {
    return [];
  }
  return (parsed?.machines ?? [])
    .filter((m) => m && typeof m.name === "string" && m.name && !m.temporary)
    .map((m) => ({
      name: m.name,
      target: String(m.target ?? m.name),
      host: m.host ?? null,
      state: m.state ?? null,
      why: m.why ?? null,
      via: Boolean(m.via),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** "8080" (same port on both ends) or "3000:8080" (host:remote). */
export function parseForwardInput(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return { ok: false, error: "Type a port, or local:remote." };
  const parts = raw.split(":");
  if (parts.length > 2) return { ok: false, error: "Use a port, or local:remote." };
  if (parts.length === 1) {
    const remote = portNumber(parts[0]);
    if (!remote) return { ok: false, error: `“${raw}” is not a port (1–65535).` };
    return { ok: true, local: remote, remote };
  }
  const local = portNumber(parts[0]);
  const remote = portNumber(parts[1]);
  if (!local || !remote) {
    return { ok: false, error: `Use two ports, local:remote (1–65535).` };
  }
  return { ok: true, local, remote };
}

function normalizeHost(value) {
  let host = String(value ?? "").trim();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (!host || host === "*" || host === "0.0.0.0" || host === "::") return "*";
  return host;
}

/** Splits "127.0.0.1:3000", "[::1]:3000", "*:3000" or netstat's "host.3000". */
export function splitAddrPort(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  let match = text.match(/^\[(.*)\]:(\d+)$/);
  if (match) return { host: normalizeHost(match[1]), port: Number(match[2]) };
  let at = text.lastIndexOf(":");
  if (at > 0 && /^\d+$/.test(text.slice(at + 1))) {
    return { host: normalizeHost(text.slice(0, at)), port: Number(text.slice(at + 1)) };
  }
  at = text.lastIndexOf(".");
  if (at > 0 && /^\d+$/.test(text.slice(at + 1))) {
    return { host: normalizeHost(text.slice(0, at)), port: Number(text.slice(at + 1)) };
  }
  return null;
}

function decodeProcHost(hex) {
  if (!/^[0-9a-fA-F]{8}$/.test(hex)) return "*";
  const bytes = [0, 2, 4, 6].map((i) => parseInt(hex.slice(i, i + 2), 16)).reverse();
  return bytes.join(".");
}

/** One row per port, with every process name, pid and bind address merged. */
export function normalizePorts(entries) {
  const byPort = new Map();
  for (const entry of entries ?? []) {
    const port = portNumber(entry?.port);
    if (!port) continue;
    let row = byPort.get(port);
    if (!row) {
      row = { port, names: [], pids: [], binds: [] };
      byPort.set(port, row);
    }
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (name && !row.names.includes(name)) row.names.push(name);
    const pid = Number(entry.pid);
    if (Number.isInteger(pid) && pid > 0 && !row.pids.includes(pid)) row.pids.push(pid);
    const bind = normalizeHost(entry.host);
    if (!row.binds.includes(bind)) row.binds.push(bind);
  }
  return [...byPort.values()]
    .map((row) => ({
      port: row.port,
      name: row.names[0] ?? null,
      names: row.names,
      pid: row.pids[0] ?? null,
      pids: row.pids,
      binds: row.binds.sort(),
    }))
    .sort((a, b) => a.port - b.port);
}

function parseLsof(lines) {
  const entries = [];
  let pid = null;
  let name = null;
  for (const line of lines) {
    if (line.startsWith("p")) {
      const value = Number(line.slice(1));
      pid = Number.isInteger(value) ? value : null;
    } else if (line.startsWith("c")) {
      name = line.slice(1).trim() || null;
    } else if (line.startsWith("n")) {
      const address = splitAddrPort(line.slice(1));
      if (address) entries.push({ ...address, name, pid });
    }
  }
  return entries;
}

function parseSs(lines) {
  const entries = [];
  for (const raw of lines) {
    if (!/\bLISTEN\b/.test(raw)) continue;
    const fields = raw.trim().split(/\s+/);
    if (fields.length < 4) continue;
    const address = splitAddrPort(fields[3]);
    if (!address) continue;
    const rest = fields.slice(4).join(" ");
    const names = [];
    const pids = [];
    const users = /users:\((.*)\)\s*$/.exec(rest);
    if (users) {
      const pattern = /\("((?:[^"\\]|\\.)*)",pid=(\d+)/g;
      let match;
      while ((match = pattern.exec(users[1]))) {
        names.push(match[1].replace(/\\(.)/g, "$1"));
        pids.push(Number(match[2]));
      }
    }
    entries.push({ ...address, name: names[0] ?? null, pid: pids[0] ?? null });
  }
  return entries;
}

function parseProc(lines) {
  const entries = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("sl")) continue;
    const fields = line.split(/\s+/);
    if (fields.length < 5 || fields[3] !== "0A") continue;
    const at = fields[1].lastIndexOf(":");
    if (at < 0) continue;
    const hostHex = fields[1].slice(0, at);
    const port = parseInt(fields[1].slice(at + 1), 16);
    if (!Number.isInteger(port)) continue;
    entries.push({ host: decodeProcHost(hostHex), port, name: null, pid: null });
  }
  return entries;
}

function parseNetstat(lines) {
  const entries = [];
  for (const raw of lines) {
    if (!/\bLISTEN\b/.test(raw)) continue;
    const fields = raw.trim().split(/\s+/);
    const listenAt = fields.indexOf("LISTEN");
    const candidates = [fields[3], ...fields.slice(3, listenAt).reverse()].filter(Boolean);
    let address = null;
    for (const candidate of candidates) {
      const parsed = splitAddrPort(candidate);
      if (parsed && portNumber(parsed.port)) {
        address = parsed;
        break;
      }
    }
    if (address) entries.push({ ...address, name: null, pid: null });
  }
  return entries;
}

/** Parses the tagged output of the remote scan script. */
export function parseScanOutput(text) {
  const lines = String(text ?? "").replace(/\r/g, "").split("\n");
  let tool = null;
  const body = [];
  for (const line of lines) {
    if (line.startsWith("@tool ")) {
      tool = line.slice(6).trim();
      continue;
    }
    if (tool) body.push(line);
  }
  if (!tool) return [];
  let entries = [];
  if (tool === "lsof") entries = parseLsof(body);
  else if (tool === "ss") entries = parseSs(body);
  else if (tool === "proc") entries = parseProc(body);
  else if (tool === "netstat") entries = parseNetstat(body);
  return normalizePorts(entries);
}

/** The ssh destination arguments for a machine target ("host", "user@host:2222"). */
export function sshTargetArgs(target) {
  const raw = String(target ?? "").trim();
  if (!raw) throw new Error("This machine has no ssh target.");
  if (/[\s\x00-\x1f]/.test(raw)) {
    throw new Error("This machine is reached with a custom command, not plain ssh.");
  }
  let host = raw;
  let port = null;
  if (raw.startsWith("[")) {
    const match = raw.match(/^(\[[^\]]+\])(?::(\d+))?$/);
    if (!match) throw new Error("This machine's ssh target is not a plain host.");
    host = match[1];
    port = match[2] ? Number(match[2]) : null;
  } else {
    const match = raw.match(/^([^:]+):(\d+)$/);
    if (match) {
      host = match[1];
      port = Number(match[2]);
    }
  }
  if (port !== null && !portNumber(port)) {
    throw new Error("This machine's ssh target has an invalid port.");
  }
  return port === null ? [host] : ["-p", String(port), host];
}

/**
 * The arguments for `ssh`: a local forward from 127.0.0.1 on this computer to
 * the same address on the remote side, kept alive and failing loudly.
 */
export function sshForwardArgs({ target, local, remote }) {
  const from = portNumber(local);
  const to = portNumber(remote);
  if (!from || !to) throw new Error("Ports must be between 1 and 65535.");
  const destination = sshTargetArgs(target);
  return [
    "-N",
    "-o",
    "BatchMode=yes",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ConnectTimeout=8",
    "-o",
    "ServerAliveInterval=30",
    "-o",
    "ServerAliveCountMax=3",
    "-L",
    `127.0.0.1:${from}:localhost:${to}`,
    ...destination,
  ];
}

/** Labels put on the hidden terminal that runs one ssh forward. */
export function forwardLabels(machine, local, remote) {
  return {
    [FORWARD_LABEL]: String(machine),
    [LOCAL_LABEL]: String(local),
    [REMOTE_LABEL]: String(remote),
  };
}

/** Live forwarding terminals, read from Herdr's core terminal list. */
export function activeForwards(terminals) {
  const forwards = [];
  for (const terminal of terminals ?? []) {
    if (!terminal || terminal.state !== "live") continue;
    const labels = terminal.labels ?? {};
    const machine = labels[FORWARD_LABEL];
    if (!machine) continue;
    const local = portNumber(labels[LOCAL_LABEL]);
    const remote = portNumber(labels[REMOTE_LABEL]);
    if (!local || !remote) continue;
    forwards.push({
      address: terminal.address,
      machine: String(machine),
      local,
      remote,
      name: terminal.name ?? null,
    });
  }
  return forwards.sort(
    (a, b) => a.machine.localeCompare(b.machine) || a.local - b.local || a.remote - b.remote,
  );
}
