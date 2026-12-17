// Port forwarding: pick a listening port on an ssh machine and forward it to
// the same port on this computer, or type a port (or local:remote) by hand.
// Opened as a popup from the command palette or a key bound to `mod.open ports`.
//
// Each forward is a hidden Herdr core terminal running `ssh -N -L ...`, labelled
// so the popup (and later opens) can list and stop it. Closing the popup leaves
// forwards running.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { checking, closeOverlay, props, run, spaces, terminals, theme } from "herdr";
import {
  activeForwards,
  parseForwardInput,
  portNumber,
} from "./lib.js";
import {
  inspectForward,
  listMachines,
  scanRemotePorts,
  startForward,
  stopForward,
} from "./ports.js";

const MACHINE_KEY = "ports.machine";
const POLL_MS = 6_000;
const SCAN_FRESH_MS = 4_000;
const SPINNER = "mods/workspace-chrome/spinner.svg";
const SERVER_ICON = "mods/workspace-chrome/server.svg";

const message = (error) => String(error?.message ?? error ?? "Something went wrong.");
const portKey = (machine, port) => `${machine}\0${port}`;

function readSelectedMachine() {
  try {
    return localStorage.getItem(MACHINE_KEY);
  } catch {
    return null;
  }
}

function saveSelectedMachine(name) {
  try {
    localStorage.setItem(MACHINE_KEY, name);
  } catch {
    // Remembering the machine is a nicety; the popup still works without storage.
  }
}

function machineColor(t, state) {
  switch (state) {
    case "connected":
      return t.done;
    case "connecting":
      return t.working;
    case "needs_login":
    case "unreachable":
      return t.blocked;
    default:
      return t.dim;
  }
}

function machineTip(machine) {
  const parts = [];
  if (machine.state) {
    const state = String(machine.state).replace(/_/g, " ");
    parts.push(machine.why ? `${state}: ${machine.why}` : state);
  }
  if (machine.via) parts.push("Reached with a custom command; ssh forwarding is unavailable.");
  else parts.push(`ssh ${machine.target}`);
  return parts.join(" · ");
}

export default class PortForwarding extends View {
  init(_props, cx) {
    this.machines = [];
    this.machinesError = null;
    this.machinesLoading = true;
    this.polling = false;
    this.selected = readSelectedMachine();
    this.scans = new Map(); // machine name -> { ports, error, at }
    this.scanning = null;
    this.selectedPorts = new Set(); // "machine\0port"
    this.problems = [];
    this.typed = "";
    this.inputFocused = false;
    this.starting = false;
    this.stopped = new Set(); // addresses the person stopped or we already reported

    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Port on remote, or local:remote" });
    this.input.on("change", (_event, cx) => {
      this.typed = this.input.value();
      cx.notify();
    });
    this.input.on("submit", (_event, cx) => this.forwardTyped(cx));
    this.input.on("focus", (_event, cx) => {
      this.inputFocused = true;
      cx.notify();
    });
    this.input.on("blur", (_event, cx) => {
      this.inputFocused = false;
      cx.notify();
    });
    this.handle.focus();
    this.input.focus();

    if (checking()) return;
    cx.timer.after(600, () => this.input.focus());
    this.poll(cx, true);
    cx.timer.every(POLL_MS, (cx) => this.poll(cx, false));
  }

  close() {
    const overlay = props()?.overlay;
    if (overlay) closeOverlay(overlay);
  }

  activeMachineName() {
    const active = spaces().find((space) => space.active);
    return active?.machine ?? null;
  }

  machine() {
    return this.machines.find((machine) => machine.name === this.selected) ?? null;
  }

  currentPorts(machine) {
    return this.scans.get(machine.name)?.ports ?? [];
  }

  /** Refreshes machines and reuses or starts a port scan for the selected one. */
  poll(cx, initial) {
    if (this.polling) return;
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        const result = await listMachines();
        const changed = this.applyMachines(result, initial);
        this.scanSelected(cx, initial || changed);
      } finally {
        this.polling = false;
        try {
          cx.notify();
        } catch {
          // The popup closed or the mod reloaded; nothing left to redraw.
        }
      }
    });
  }

  applyMachines(result, choose) {
    this.machinesLoading = false;
    this.machinesError = result.error ?? null;
    if (!result.error) this.machines = result.machines;
    const names = this.machines.map((machine) => machine.name);
    let next = this.selected && names.includes(this.selected) ? this.selected : null;
    if (!next || choose) {
      const here = choose ? this.activeMachineName() : null;
      const saved = readSelectedMachine();
      if (here && names.includes(here)) next = here;
      else if (saved && names.includes(saved)) next = saved;
      else if (!next) next = names[0] ?? null;
    }
    const changed = next !== this.selected;
    this.selected = next;
    if (changed && next) saveSelectedMachine(next);
    return changed;
  }

  scanSelected(cx, force) {
    const machine = this.machine();
    if (!machine) return;
    const cached = this.scans.get(machine.name);
    if (!force && cached && Date.now() - cached.at < SCAN_FRESH_MS) return;
    if (this.scanning === machine.name) return;
    this.scanning = machine.name;
    cx.spawn(async (cx) => {
      const result = await scanRemotePorts(machine);
      this.scans.set(machine.name, {
        ports: result.ports,
        error: result.error,
        at: Date.now(),
      });
      if (this.scanning === machine.name) this.scanning = null;
      cx.notify();
    });
  }

  refresh(cx) {
    this.problems = [];
    cx.spawn(async (cx) => {
      const result = await listMachines();
      this.applyMachines(result, false);
      this.scanSelected(cx, true);
      cx.notify();
    });
  }

  selectMachine(name, cx) {
    if (this.selected === name) return;
    this.selected = name;
    saveSelectedMachine(name);
    this.problems = [];
    this.scanSelected(cx, true);
    cx.notify();
  }

  togglePort(machineName, port, cx) {
    const key = portKey(machineName, port);
    if (this.selectedPorts.has(key)) this.selectedPorts.delete(key);
    else this.selectedPorts.add(key);
    this.problems = [];
    cx.notify();
  }

  /** Starts ssh forwards for the chosen items; verifies they did not die at once. */
  startMany(machine, items, cx) {
    if (this.starting || !items.length) return;
    this.starting = true;
    this.problems = [];
    cx.spawn(async (cx) => {
      const errors = [];
      const started = [];
      const results = await Promise.all(
        items.map(async (item) => ({
          item,
          result: await startForward(machine, item.local, item.remote),
        })),
      );
      for (const { item, result } of results) {
        if (result.ok) {
          this.selectedPorts.delete(portKey(machine.name, item.remote));
          started.push({ item, address: result.address });
        } else {
          errors.push(`:${item.remote} — ${result.error}`);
        }
      }
      if (started.length) {
        await cx.sleep(900);
        errors.push(...(await this.verifyStarted(started)));
      }
      this.starting = false;
      if (errors.length) this.problems = errors;
      cx.notify();

      if (started.length) {
        // ConnectTimeout is 8 seconds; catch an unreachable machine after it.
        await cx.sleep(8_500);
        const late = await this.verifyStarted(started);
        if (late.length) {
          this.problems = late;
          cx.notify();
        }
      }
    });
  }

  async verifyStarted(started) {
    const errors = [];
    for (const entry of started) {
      if (this.stopped.has(entry.address)) continue;
      const state = await inspectForward(entry.address);
      if (state.live || state.gone) continue;
      this.stopped.add(entry.address);
      errors.push(`:${entry.item.remote} — ${state.error || "ssh exited before the forward was ready."}`);
      await stopForward(entry.address);
    }
    return errors;
  }

  forwardSelected(cx) {
    const machine = this.machine();
    if (!machine || this.starting) return;
    const active = activeForwards(terminals());
    const ports = this.currentPorts(machine).filter(
      (port) =>
        this.selectedPorts.has(portKey(machine.name, port.port)) &&
        !active.some((forward) => forward.machine === machine.name && forward.remote === port.port),
    );
    if (!ports.length) return;
    this.startMany(
      machine,
      ports.map((port) => ({ local: port.port, remote: port.port })),
      cx,
    );
  }

  forwardTyped(cx) {
    const machine = this.machine();
    if (!machine) {
      this.problems = ["Pick a machine first."];
      cx.notify();
      return;
    }
    if (machine.via) {
      this.problems = [`${machine.name} is reached with a custom command; port forwarding needs plain ssh.`];
      cx.notify();
      return;
    }
    if (this.starting) return;
    const parsed = parseForwardInput(this.typed);
    if (!parsed.ok) {
      this.problems = [parsed.error];
      cx.notify();
      return;
    }
    this.input.set_value("");
    this.typed = "";
    this.startMany(machine, [{ local: parsed.local, remote: parsed.remote }], cx);
  }

  stop(forward, cx) {
    this.stopped.add(forward.address);
    cx.spawn(async (cx) => {
      await stopForward(forward.address);
      cx.notify();
    });
  }

  // ---- rendering ----

  iconButton(t, id, glyph, on, tip) {
    return h_flex()
      .id(id)
      .size(24)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .text_size(14)
      .text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .on_click(on)
      .child(glyph);
  }

  button(t, id, label, on, { enabled = true, reason = null, height = 28 } = {}) {
    const base = h_flex()
      .id(id)
      .h(height)
      .flex_none()
      .px(12)
      .items_center()
      .rounded(7)
      .text_size(12)
      .font_medium();
    if (enabled) {
      return base
        .cursor_pointer()
        .bg(t.solid)
        .text_color(t.solid_foreground)
        .hover((s) => s.opacity(0.9))
        .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
        .on_click(on)
        .child(label);
    }
    return base
      .bg(t.raised)
      .text_color(t.dim)
      .when(Boolean(reason), (el) => el.tooltip(reason))
      .child(label);
  }

  header(t, cx) {
    return h_flex()
      .flex_none()
      .items_center()
      .gap(8)
      .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Port forwarding"))
      .when(Boolean(this.machine()), (el) =>
        el.child(
          this.iconButton(t, "ports-refresh", "↻", (_event, cx) => this.refresh(cx), "Rescan ports"),
        ),
      )
      .child(
        div()
          .id("ports-esc")
          .px(6)
          .py(2)
          .rounded(5)
          .text_size(11)
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => this.close())
          .child("Esc"),
      );
  }

  machineBar(t) {
    return h_flex()
      .flex_none()
      .gap(6)
      .items_center()
      .children(
        this.machines.map((machine) => {
          const on = machine.name === this.selected;
          return h_flex()
            .id(`ports-machine-${machine.name}`)
            .h(26)
            .px(9)
            .gap(6)
            .flex_none()
            .items_center()
            .rounded(6)
            .cursor_pointer()
            .tooltip(machineTip(machine))
            .when(on, (el) => el.bg(t.selected).text_color(t.foreground).font_semibold())
            .when(!on, (el) =>
              el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)),
            )
            .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
            .on_click((_event, cx) => this.selectMachine(machine.name, cx))
            .child(div().size(6).rounded_full().flex_none().bg(machineColor(t, machine.state)))
            .child(div().flex_none().child(machine.name))
            .when(Boolean(machine.via), (el) =>
              el.child(div().flex_none().text_size(9.5).text_color(t.dim).child("via")),
            );
        }),
      );
  }

  activeSection(t, active, cx) {
    return v_flex()
      .flex_none()
      .gap(4)
      .child(
        h_flex()
          .flex_none()
          .h(18)
          .items_center()
          .text_size(11)
          .font_medium()
          .text_color(t.dim)
          .child(`ACTIVE · ${active.length}`),
      )
      .child(
        v_flex()
          .id("ports-active")
          .flex_none()
          .max_h(110)
          .gap(1)
          .overflow_y_scrollbar()
          .children(
            active.map((forward) =>
              h_flex()
                .id(`ports-active-${forward.address}`)
                .h(28)
                .flex_none()
                .mx(2)
                .px(8)
                .gap(8)
                .items_center()
                .rounded(6)
                .hover((s) => s.bg(t.hover))
                .child(div().size(6).rounded_full().flex_none().bg(t.done))
                .child(div().flex_none().font_semibold().text_color(t.foreground).child(`localhost:${forward.local}`))
                .child(div().flex_none().text_color(t.dim).child("→"))
                .child(
                  div()
                    .flex_none()
                    .text_color(t.muted)
                    .child(`${forward.machine}:${forward.remote}`),
                )
                .child(div().flex_1())
                .child(
                  h_flex()
                    .id(`ports-stop-${forward.address}`)
                    .size(20)
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .rounded(5)
                    .cursor_pointer()
                    .text_size(13)
                    .text_color(t.dim)
                    .tooltip("Stop forwarding")
                    .hover((s) => s.bg(t.hover).text_color(t.blocked))
                    .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
                    .on_click((_event, cx) => this.stop(forward, cx))
                    .child("×"),
                ),
            ),
          ),
      );
  }

  sectionLabel(t, text, scanning, count) {
    return h_flex()
      .flex_none()
      .h(18)
      .items_center()
      .gap(7)
      .text_size(11)
      .font_medium()
      .text_color(t.dim)
      .child(text)
      .when(scanning, (el) =>
        el.child(svg(SPINNER).size(12).flex_none().text_color(t.working).spin(900)),
      )
      .child(div().flex_1())
      .when(count !== null, (el) => el.child(div().font_normal().child(count)));
  }

  portRow(t, machine, port, active, cx) {
    const forwarded = active.find(
      (forward) => forward.machine === machine.name && forward.remote === port.port,
    );
    const selected = !forwarded && this.selectedPorts.has(portKey(machine.name, port.port));
    const detail = port.names.length
      ? `${port.names.slice(0, 2).join(", ")}${port.names.length > 2 ? ` +${port.names.length - 2}` : ""}`
      : "unknown process";
    const tip = [
      port.name ? `${port.names.join(", ")}${port.pid ? ` (pid ${port.pids.join(", ")})` : ""}` : "process details unavailable",
      port.binds.length ? `bound to ${port.binds.join(", ")}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    const box = h_flex()
      .size(15)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(4)
      .border_1()
      .border_color(forwarded ? t.done : selected ? t.accent : t.input)
      .text_size(10.5)
      .when(forwarded, (el) => el.bg(t.done).text_color(t.accent_foreground))
      .when(selected, (el) => el.bg(t.accent).text_color(t.accent_foreground))
      .child(forwarded || selected ? "✓" : "");

    const row = h_flex()
      .id(`ports-row-${machine.name}-${port.port}`)
      .h(34)
      .flex_none()
      .mx(2)
      .px(8)
      .gap(9)
      .items_center()
      .rounded(7)
      .tooltip(tip)
      .when(selected, (el) => el.bg(t.selected))
      .when(!forwarded, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_event, cx) => this.togglePort(machine.name, port.port, cx)),
      )
      .child(box)
      .child(div().flex_none().font_semibold().text_color(t.foreground).child(`:${port.port}`))
      .child(div().min_w(0).flex_1().truncate().text_color(t.muted).child(detail))
      .when(port.binds.length > 0, (el) =>
        el.child(
          div()
            .flex_none()
            .max_w(130)
            .truncate()
            .text_size(10.5)
            .text_color(t.dim)
            .child(port.binds.join(" ")),
        ),
      );

    if (!forwarded) return row;
    return row
      .child(
        div()
          .flex_none()
          .text_size(11)
          .text_color(t.done)
          .child(`→ localhost:${forwarded.local}`),
      )
      .child(
        h_flex()
          .id(`ports-stop-row-${machine.name}-${port.port}`)
          .size(20)
          .flex_none()
          .items_center()
          .justify_center()
          .rounded(5)
          .cursor_pointer()
          .text_size(13)
          .text_color(t.dim)
          .tooltip("Stop forwarding")
          .hover((s) => s.bg(t.hover).text_color(t.blocked))
          .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
          .on_click((_event, cx) => this.stop(forwarded, cx))
          .child("×"),
      );
  }

  portList(t, machine, scan, scanning, active, cx) {
    const ports = scan?.ports ?? [];
    const children = [];
    if (!ports.length) {
      if (scanning || !scan) {
        children.push(
          h_flex()
            .flex_none()
            .p(12)
            .gap(8)
            .items_center()
            .text_color(t.dim)
            .child(svg(SPINNER).size(13).flex_none().spin(900))
            .child(div().text_size(12).child(`Looking for listening ports on ${machine.name}…`)),
        );
      } else if (scan.error) {
        children.push(
          v_flex()
            .flex_none()
            .p(12)
            .gap(4)
            .child(div().text_size(12).text_color(t.blocked).child(`Couldn't list ports on ${machine.name}.`))
            .child(div().text_size(11.5).text_color(t.dim).child(scan.error)),
        );
      } else {
        children.push(
          v_flex()
            .flex_none()
            .p(12)
            .gap(4)
            .child(div().text_size(12).text_color(t.muted).child(`No listening TCP ports found on ${machine.name}.`))
            .child(div().text_size(11.5).text_color(t.dim).child("Type a port below to forward it anyway.")),
        );
      }
    } else {
      for (const port of ports) children.push(this.portRow(t, machine, port, active, cx));
    }
    return v_flex()
      .id("ports-list")
      .flex_1()
      .min_h(0)
      .gap(1)
      .overflow_y_scrollbar()
      .children(children);
  }

  emptyState(t) {
    if (this.machinesLoading) {
      return v_flex()
        .flex_1()
        .items_center()
        .justify_center()
        .gap(8)
        .text_color(t.dim)
        .child(svg(SPINNER).size(14).flex_none().spin(900))
        .child(div().text_size(12.5).child("Looking for machines…"));
    }
    return v_flex()
      .flex_1()
      .items_center()
      .justify_center()
      .gap(8)
      .px(20)
      .child(svg(SERVER_ICON).size(20).text_color(t.dim))
      .child(div().text_size(13).text_color(t.muted).child("No ssh machines yet"))
      .child(
        div()
          .text_size(12)
          .line_height("18px")
          .text_color(t.dim)
          .child("Add one in Settings → Machines, or with `hc machine add <host>`."),
      )
      .when(Boolean(this.machinesError), (el) =>
        el.child(div().text_size(12).text_color(t.blocked).child(this.machinesError)),
      )
      .child(
        this.button(
          t,
          "ports-add-machine",
          "Add a machine…",
          () => {
            this.close();
            run("mod.open", { name: "machine-add" });
          },
          { height: 30 },
        ),
      );
  }

  manualRow(t, machine, cx) {
    const unavailable = machine.via;
    return v_flex()
      .flex_none()
      .gap(5)
      .child(
        div()
          .text_size(11)
          .text_color(t.dim)
          .child(
            unavailable
              ? `${machine.name} is reached with a custom command; port forwarding needs plain ssh.`
              : `Forward another port on ${machine.name} — a port, or local:remote`,
          ),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            Input.new(this.input)
              .flex_1()
              .h(34)
              .px(10)
              .gap(6)
              .items_center()
              .rounded(8)
              .border_1()
              .border_color(this.inputFocused ? t.accent : t.input)
              .bg(t.background)
              .text_size(13)
              .text_color(t.foreground),
          )
          .child(
            this.button(
              t,
              "ports-forward-typed",
              "Forward",
              (_event, cx) => this.forwardTyped(cx),
              {
                enabled: !unavailable && !this.starting && Boolean(this.typed.trim()),
                reason: unavailable
                  ? "This machine is not reached with plain ssh."
                  : this.starting
                    ? "Starting the last forward…"
                    : "Type a port or local:remote first.",
                height: 34,
              },
            ),
          ),
      );
  }

  actionRow(t, machine) {
    const active = activeForwards(terminals());
    const chosen = this.currentPorts(machine).filter(
      (port) =>
        this.selectedPorts.has(portKey(machine.name, port.port)) &&
        !active.some((forward) => forward.machine === machine.name && forward.remote === port.port),
    );
    const count = chosen.length;
    const unavailable = machine.via;
    return h_flex()
      .flex_none()
      .items_center()
      .gap(8)
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(11)
          .text_color(t.muted)
          .child(
            unavailable
              ? "Plain ssh machines only"
              : count
                ? "Forwards bind to 127.0.0.1 on this computer."
                : "Pick ports above, or type one below.",
          ),
      )
      .child(
        this.button(
          t,
          "ports-forward-selected",
          count ? `Forward ${count} ${count === 1 ? "port" : "ports"}` : "Forward selected",
          (_event, cx) => this.forwardSelected(cx),
          {
            enabled: count > 0 && !this.starting && !unavailable,
            reason: unavailable
              ? "This machine is not reached with plain ssh."
              : this.starting
                ? "Starting the last forward…"
                : "Pick one or more listening ports first.",
          },
        ),
      );
  }

  problemLine(t, problems) {
    return h_flex()
      .flex_none()
      .items_center()
      .gap(6)
      .text_size(11.5)
      .line_height("16px")
      .text_color(t.blocked)
      .child(div().flex_none().font_semibold().child("!"))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .tooltip(problems.join("\n"))
          .child(problems.length > 1 ? `${problems[0]} (+${problems.length - 1} more)` : problems[0]),
      );
  }

  render(cx) {
    const t = theme();
    const machine = this.machine();
    const active = activeForwards(terminals());
    const scan = machine ? this.scans.get(machine.name) : null;
    const scanning = Boolean(machine && this.scanning === machine.name);
    const ports = scan?.ports ?? [];
    const footerProblems = [
      ...(scan?.error && ports.length ? [scan.error] : []),
      ...(this.machinesError && this.machines.length ? [this.machinesError] : []),
      ...this.problems,
    ];

    return v_flex()
      .id("ports-root")
      .track_focus(this.handle)
      .w_full()
      .h_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .text_color(t.foreground)
      .on_key_down((event, cx) => {
        if (event.key === "escape") {
          cx.stop_propagation();
          this.close();
        } else if (event.key === "r" && event.modifiers.control) {
          cx.stop_propagation();
          this.refresh(cx);
        }
      })
      .child(this.header(t, cx))
      .when(this.machines.length > 0, (el) => el.child(this.machineBar(t)))
      .when(active.length > 0, (el) => el.child(this.activeSection(t, active, cx)))
      .when(this.machines.length === 0, (el) => el.child(this.emptyState(t)))
      .when(Boolean(machine) && this.machines.length > 0, (el) =>
        el
          .child(this.sectionLabel(t, `LISTENING ON ${machine.name}`, scanning, scan ? `${ports.length} ${ports.length === 1 ? "port" : "ports"}` : null))
          .child(this.portList(t, machine, scan, scanning, active, cx))
          .child(this.manualRow(t, machine, cx))
          .child(this.actionRow(t, machine)),
      )
      .when(footerProblems.length > 0, (el) => el.child(this.problemLine(t, footerProblems)));
  }
}
