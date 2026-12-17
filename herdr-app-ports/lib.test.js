import { describe, expect, test } from "bun:test";
import {
  activeForwards,
  forwardLabels,
  parseForwardInput,
  parseMachines,
  parseScanOutput,
  portNumber,
  sshForwardArgs,
  sshTargetArgs,
  splitAddrPort,
} from "./lib.js";

describe("portNumber", () => {
  test("accepts 1..65535", () => {
    expect(portNumber("1")).toBe(1);
    expect(portNumber(" 8080 ")).toBe(8080);
    expect(portNumber(65535)).toBe(65535);
  });

  test("rejects everything else", () => {
    expect(portNumber(0)).toBeNull();
    expect(portNumber("65536")).toBeNull();
    expect(portNumber("-1")).toBeNull();
    expect(portNumber("80a")).toBeNull();
    expect(portNumber("")).toBeNull();
    expect(portNumber(null)).toBeNull();
  });
});

describe("parseMachines", () => {
  test("keeps useful machines sorted, drops temporary ones", () => {
    const stdout = JSON.stringify({
      machines: [
        { name: "vps", target: "can@10.0.0.7:2222", host: "vps", state: "connected", version: "1" },
        { name: "box", target: "box", host: "box", state: "unreachable", why: "offline", version: "1" },
        { name: "tmp", target: "tmp", host: "tmp", state: "connected", temporary: true, version: "1" },
        { name: "fly", target: "fly ssh console -C", host: "fly", state: "connected", via: true, version: "1" },
      ],
    });
    const machines = parseMachines(stdout);
    expect(machines.map((m) => m.name)).toEqual(["box", "fly", "vps"]);
    expect(machines.find((m) => m.name === "vps")).toMatchObject({
      target: "can@10.0.0.7:2222",
      state: "connected",
      via: false,
    });
    expect(machines.find((m) => m.name === "box")).toMatchObject({
      state: "unreachable",
      why: "offline",
    });
    expect(machines.find((m) => m.name === "fly").via).toBe(true);
  });

  test("bad JSON or empty means no machines", () => {
    expect(parseMachines("not json")).toEqual([]);
    expect(parseMachines("")).toEqual([]);
    expect(parseMachines('{"machines":[]}')).toEqual([]);
  });
});

describe("parseForwardInput", () => {
  test("one port forwards the same port on both ends", () => {
    expect(parseForwardInput("3000")).toEqual({ ok: true, local: 3000, remote: 3000 });
  });

  test("local:remote splits the two ends", () => {
    expect(parseForwardInput("8080:3000")).toEqual({ ok: true, local: 8080, remote: 3000 });
  });

  test("rejects junk and bad port ranges", () => {
    expect(parseForwardInput("").ok).toBe(false);
    expect(parseForwardInput("abc").ok).toBe(false);
    expect(parseForwardInput("0").ok).toBe(false);
    expect(parseForwardInput("70000").ok).toBe(false);
    expect(parseForwardInput("3000:4000:5000").ok).toBe(false);
    expect(parseForwardInput("3000:").ok).toBe(false);
  });
});

describe("splitAddrPort", () => {
  test("reads IPv4, bracketed IPv6 and wildcard addresses", () => {
    expect(splitAddrPort("127.0.0.1:3000")).toEqual({ host: "127.0.0.1", port: 3000 });
    expect(splitAddrPort("[::1]:3000")).toEqual({ host: "::1", port: 3000 });
    expect(splitAddrPort("*:3000")).toEqual({ host: "*", port: 3000 });
    expect(splitAddrPort("[::]:3000")).toEqual({ host: "*", port: 3000 });
    expect(splitAddrPort("0.0.0.0:3000")).toEqual({ host: "*", port: 3000 });
  });

  test("reads netstat's dotted host.port form", () => {
    expect(splitAddrPort("127.0.0.1.3000")).toEqual({ host: "127.0.0.1", port: 3000 });
    expect(splitAddrPort("*.8080")).toEqual({ host: "*", port: 8080 });
    expect(splitAddrPort("fe80::1%lo0.3000")).toEqual({ host: "fe80::1%lo0", port: 3000 });
    expect(splitAddrPort("*.*")).toBeNull();
    expect(splitAddrPort("")).toBeNull();
  });
});

describe("parseScanOutput", () => {
  test("lsof: groups a port's IPv4 and IPv6 listeners and carries process info", () => {
    const out = [
      "@tool lsof",
      "p123",
      "cnode",
      "n127.0.0.1:3000",
      "n[::1]:3000",
      "p456",
      "cpostgres",
      "n*:5432",
      "p123",
      "cnode",
      "n127.0.0.1:9229",
    ].join("\n");
    const ports = parseScanOutput(out);
    expect(ports.map((p) => p.port)).toEqual([3000, 5432, 9229]);
    expect(ports[0]).toMatchObject({
      port: 3000,
      name: "node",
      names: ["node"],
      pid: 123,
      binds: ["127.0.0.1", "::1"],
    });
    expect(ports[1]).toMatchObject({ port: 5432, name: "postgres", pid: 456, binds: ["*"] });
  });

  test("ss: reads the local column and users, even without process details", () => {
    const out = [
      "@tool ss",
      "State Recv-Q Send-Q Local Address:Port Peer Address:Port Process",
      'LISTEN 0 4096 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=42,fd=20))',
      'LISTEN 0 4096 [::]:8080 [::]:* users:(("python3",pid=99,fd=3),("python3",pid=100,fd=4))',
      "LISTEN 0 4096 0.0.0.0:5432 0.0.0.0:*",
      "ESTAB 0 0 127.0.0.1:3000 127.0.0.1:51000",
    ].join("\n");
    const ports = parseScanOutput(out);
    expect(ports).toHaveLength(3);
    expect(ports.map((p) => p.port)).toEqual([3000, 5432, 8080]);
    expect(ports.find((p) => p.port === 3000)).toMatchObject({
      name: "node",
      pid: 42,
      binds: ["127.0.0.1"],
    });
    expect(ports.find((p) => p.port === 8080)).toMatchObject({
      name: "python3",
      pid: 99,
      binds: ["*"],
    });
    expect(ports.find((p) => p.port === 5432)).toMatchObject({
      name: null,
      pid: null,
      binds: ["*"],
    });
  });

  test("proc: parses /proc/net/tcp hex addresses and drops non-listeners", () => {
    const out = [
      "@tool proc",
      "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
      "   0: 0100007F:0BB8 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 12345 1 0 0",
      "   1: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 23456 1 0 0",
      "   2: 0100007F:0BB8 0100007F:C350 01 00000000:00000000 00:00000000 00000000  1000        0 34567 1 0 0",
      "   3: 00000000000000000000000000000000:1F90 00000000000000000000000000000000:0000 0A 0 0 0 0 0 0 0 0 45678",
    ].join("\n");
    const ports = parseScanOutput(out);
    expect(ports.map((p) => p.port)).toEqual([22, 3000, 8080]);
    expect(ports.find((p) => p.port === 3000)?.binds).toEqual(["127.0.0.1"]);
    expect(ports.find((p) => p.port === 22)?.binds).toEqual(["*"]);
    expect(ports.find((p) => p.port === 8080)?.binds).toEqual(["*"]);
  });

  test("netstat: reads BSD dotted and Linux colon listener rows", () => {
    const bsd = [
      "@tool netstat",
      "tcp4       0      0  127.0.0.1.3000         *.*                    LISTEN",
      "tcp46      0      0  *.8080                 *.*                    LISTEN",
      "tcp4       0      0  127.0.0.1.50000        127.0.0.1.51000        ESTABLISHED",
    ].join("\n");
    expect(parseScanOutput(bsd).map((p) => p.port)).toEqual([3000, 8080]);

    const linux = [
      "@tool netstat",
      "tcp        0      0 0.0.0.0:5432            0.0.0.0:*               LISTEN",
      "tcp6       0      0 :::3000                 :::*                    LISTEN",
    ].join("\n");
    const ports = parseScanOutput(linux);
    expect(ports.map((p) => p.port)).toEqual([3000, 5432]);
    expect(ports[0].binds).toEqual(["*"]);
  });

  test("no tool marker or unknown tool means nothing", () => {
    expect(parseScanOutput("")).toEqual([]);
    expect(parseScanOutput("LISTEN 0 4096 127.0.0.1:3000 0.0.0.0:*")).toEqual([]);
    expect(parseScanOutput("@tool something\nwhatever")).toEqual([]);
  });
});

describe("ssh arguments", () => {
  test("plain host aliases pass through", () => {
    expect(sshTargetArgs("vps")).toEqual(["vps"]);
    expect(sshTargetArgs("can@host")).toEqual(["can@host"]);
  });

  test("host:port becomes -p host", () => {
    expect(sshTargetArgs("can@10.0.0.7:2222")).toEqual(["-p", "2222", "can@10.0.0.7"]);
    expect(sshTargetArgs("[fe80::1]:2200")).toEqual(["-p", "2200", "[fe80::1]"]);
    expect(sshTargetArgs("[fe80::1]")).toEqual(["[fe80::1]"]);
  });

  test("raw IPv6 without brackets is kept whole, not split at the last colon", () => {
    expect(sshTargetArgs("fe80::1")).toEqual(["fe80::1"]);
  });

  test("custom command targets and bad ports are refused", () => {
    expect(() => sshTargetArgs("fly ssh console -C")).toThrow();
    expect(() => sshTargetArgs("")).toThrow();
    expect(() => sshTargetArgs("host:99999")).toThrow();
  });

  test("forward args bind loopback locally, use localhost remotely and fail loudly", () => {
    const args = sshForwardArgs({ target: "can@10.0.0.7:2222", local: 3000, remote: 8080 });
    expect(args).toContain("-N");
    expect(args).toContain("ExitOnForwardFailure=yes");
    expect(args).toContain("BatchMode=yes");
    expect(args[args.indexOf("-L") + 1]).toBe("127.0.0.1:3000:localhost:8080");
    expect(args.slice(-3)).toEqual(["-p", "2222", "can@10.0.0.7"]);
    expect(() => sshForwardArgs({ target: "vps", local: 0, remote: 80 })).toThrow();
  });
});

describe("forward labels and live forwards", () => {
  test("labels round-trip through activeForwards for live terminals only", () => {
    const labels = forwardLabels("vps", 3000, 8080);
    expect(labels).toEqual({
      "herdr-ports": "vps",
      "herdr-ports-local": "3000",
      "herdr-ports-remote": "8080",
    });
    const forwards = activeForwards([
      { address: "t7", state: "live", labels },
      {
        address: "t8",
        state: "live",
        labels: { "herdr-ports": "box", "herdr-ports-local": "4000", "herdr-ports-remote": "4000" },
      },
      { address: "t9", state: "finished", labels: forwardLabels("vps", 9999, 9999) },
      { address: "t10", state: "live", labels: { "herdr-ports": "vps" } },
      { address: "t11", state: "live", labels: {} },
    ]);
    expect(forwards).toEqual([
      { address: "t8", machine: "box", local: 4000, remote: 4000, name: null },
      { address: "t7", machine: "vps", local: 3000, remote: 8080, name: null },
    ]);
  });
});
