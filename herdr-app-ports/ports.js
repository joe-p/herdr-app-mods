// Runtime side of port forwarding: list machines, scan listening ports on one
// of them, start a hidden ssh forward as a Herdr core terminal, and clean it up.

import { exec, hc, terminals } from "herdr";
import {
  activeForwards,
  forwardLabels,
  parseMachines,
  parseScanOutput,
  sshForwardArgs,
} from "./lib.js";

const message = (error) => String(error?.message ?? error ?? "Something went wrong.");

function firstLine(text) {
  return String(text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
}

function screenTail(text) {
  const plain = String(text ?? "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
  const lines = plain
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const tail = lines.slice(-2).join(" — ");
  return tail.length > 240 ? `${tail.slice(0, 239)}…` : tail;
}

// One round trip to the remote shell: pick a listener tool that exists there
// and print its output after a marker the parser switches on.
const SCAN_SCRIPT = `
if [ "$(uname -s 2>/dev/null)" = "Darwin" ]; then
  if command -v lsof >/dev/null 2>&1; then
    echo "@tool lsof"
    lsof -nP -iTCP -sTCP:LISTEN -Fpcn 2>/dev/null || true
  elif command -v netstat >/dev/null 2>&1; then
    echo "@tool netstat"
    netstat -an -p tcp 2>/dev/null || true
  fi
else
  if command -v ss >/dev/null 2>&1; then
    echo "@tool ss"
    ss -ltnp 2>/dev/null || true
  elif [ -r /proc/net/tcp ]; then
    echo "@tool proc"
    cat /proc/net/tcp 2>/dev/null || true
    [ -r /proc/net/tcp6 ] && cat /proc/net/tcp6 2>/dev/null || true
  elif command -v lsof >/dev/null 2>&1; then
    echo "@tool lsof"
    lsof -nP -iTCP -sTCP:LISTEN -Fpcn 2>/dev/null || true
  elif command -v netstat >/dev/null 2>&1; then
    echo "@tool netstat"
    netstat -an 2>/dev/null || true
  fi
fi
`;

/** The machines Herdr can reach (`hc machine ls --json`), without temporary ones. */
export async function listMachines() {
  const result = await hc(["machine", "ls", "--json"]).catch((error) => ({
    code: 1,
    stdout: "",
    stderr: message(error),
  }));
  if (result.code !== 0) {
    return { machines: [], error: firstLine(result.stderr) || "Couldn't list machines." };
  }
  return { machines: parseMachines(result.stdout), error: null };
}

/** Listening TCP ports on a machine, read without installing anything there. */
export async function scanRemotePorts(machine) {
  try {
    const result = await exec("sh", ["-c", SCAN_SCRIPT], {
      on: machine.name,
      timeout: 20_000,
    });
    const ports = parseScanOutput(result.stdout);
    if (!ports.length && result.code !== 0) {
      return {
        ports,
        error: firstLine(result.stderr) || `Port scan failed (exit ${result.code}).`,
      };
    }
    return { ports, error: null };
  } catch (error) {
    return { ports: [], error: message(error) };
  }
}

/**
 * Starts one forward in a hidden Herdr terminal (no pane, no parent, no notes)
 * so it survives this popup closing. Returns the terminal address to watch.
 */
export async function startForward(machine, local, remote) {
  if (machine.via) {
    return {
      ok: false,
      error: `${machine.name} is reached with a custom command, not plain ssh.`,
    };
  }
  let sshArgs;
  try {
    sshArgs = sshForwardArgs({ target: machine.target, local, remote });
  } catch (error) {
    return { ok: false, error: message(error) };
  }
  const live = activeForwards(terminals());
  const clash = live.find((forward) => forward.local === local);
  if (clash) {
    return {
      ok: false,
      error:
        clash.machine === machine.name && clash.remote === remote
          ? `Port ${remote} is already forwarded to ${machine.name}.`
          : `Host port ${local} is already forwarded to ${clash.machine}:${clash.remote}.`,
    };
  }

  const args = ["run", "--bg", "--json", "--no-parent", "--no-notify"];
  for (const [key, value] of Object.entries(forwardLabels(machine.name, local, remote))) {
    args.push("--label", `${key}=${value}`);
  }
  args.push("--", "ssh", ...sshArgs);

  const result = await hc(args).catch((error) => ({
    code: 1,
    stdout: "",
    stderr: message(error),
  }));
  if (result.code !== 0) {
    return {
      ok: false,
      error: firstLine(result.stderr) || firstLine(result.stdout) || "Couldn't start ssh.",
    };
  }
  let address = null;
  try {
    address = JSON.parse(result.stdout).address;
  } catch {
    // handled below
  }
  if (!address) return { ok: false, error: "hc run returned no terminal address." };
  return { ok: true, address };
}

/** Whether the forwarding terminal is still live; if it exited, why. */
export async function inspectForward(address) {
  const got = await hc(["get", address, "--json"]).catch(() => null);
  if (!got || got.code !== 0) return { live: false, gone: true, error: null };
  let info;
  try {
    info = JSON.parse(got.stdout);
  } catch {
    return { live: false, gone: false, error: null };
  }
  if (info.state === "live") return { live: true, gone: false, error: null };
  const read = await hc(["read", address, "--lines", "20"]).catch(() => null);
  const text = read?.code === 0 ? read.stdout : "";
  return { live: false, gone: false, error: screenTail(text) };
}

/** Stops and removes one forwarding terminal. */
export async function stopForward(address) {
  await hc(["kill", address]).catch(() => null);
  await hc(["rm", address]).catch(() => null);
}
