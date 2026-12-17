// Repo switcher: fuzzy-find a git repo and go to its space, making one if needed.
// Popup from cmd-shift-o or the command palette. Type to filter, ↑/↓ (or the
// wheel) to move, Enter to go, ctrl+r to rescan, Esc to leave.
//
// Search dirs, depth and ignores live in ~/.config/herdr-app/repo-switcher.json
// (written with defaults on first run). A dir may name another machine:
// "lima-dev:~/git" or { "machine": "lima-dev", "path": "~/git" }, or every
// machine at once with "*:~/git".

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { checking, closeOverlay, props, run, spaces, theme } from "herdr";
import { rank } from "./fuzzy.js";
import { loadConfig } from "./config.js";
import { scanRepos } from "./scan.js";
import { baseOf, parentPath, shortenHome, spaceForRepo } from "./paths.js";

const ROW_H = 32;
const LIST_CAP = 340;
const MAX_ROWS = 100;
const CACHE_MS = 5 * 60 * 1000;
const RECENT_KEY = "repo-switcher.recent";

// Survives reopening the popup (module code is shared by copies) so the second
// open is instant. Cleared by an edit that reloads the mod, and by ctrl+r.
let cache = null;

function recentMap() {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function remember(key) {
  try {
    const map = recentMap();
    map[key] = Date.now();
    localStorage.setItem(RECENT_KEY, JSON.stringify(map));
  } catch {
    // Recency is a nicety; a full or unavailable store just means no ordering.
  }
}

const message = (err) => String(err?.message ?? err);

export default class RepoSwitcher extends View {
  init(_props, cx) {
    this.query = "";
    this.at = null;
    this.scroll = 0;
    this.scanning = false;
    this.created = false;
    this.configPath = null;
    this.repos = cache?.repos ?? [];
    this.problems = cache?.problems ?? [];
    this.homes = cache?.homes ?? new Map();

    this.input = InputState.new({ placeholder: "Search git repos…" });
    this.input.on("change", (_event, cx) => {
      this.query = this.input.value();
      this.at = 0;
      this.scroll = 0;
      cx.notify();
    });
    this.input.on("submit", (_event, cx) => this.go(this.rowAt(this.at), cx));
    this.handle = cx.focus_handle();
    // The root is mounted from the first frame: hold the keyboard here, then on
    // the input. No focus timer, so nothing is stranded when the mod reloads.
    this.handle.focus();
    this.input.focus();

    if (checking()) return;
    this.refresh(cx);
  }

  close() {
    closeOverlay(props().overlay);
  }

  /** Cached results are shown at once; a scan always follows, so a new clone
   *  appears next time without waiting for the cache to age out. */
  refresh(cx) {
    if (this.scanning) return;
    this.scanning = true;
    cx.spawn(async (cx) => {
      try {
        const loaded = await loadConfig();
        this.configPath = loaded.path;
        this.created = loaded.created;
        if (!loaded.created) this.created = false;
        const scanned = await scanRepos(loaded.config);
        this.repos = scanned.repos;
        this.homes = scanned.homes;
        this.problems = [...loaded.problems, ...scanned.problems];
        cache = {
          time: Date.now(),
          repos: scanned.repos,
          problems: this.problems,
          homes: scanned.homes,
        };
      } catch (err) {
        this.problems = [`Scan failed: ${message(err)}`];
      }
      this.scanning = false;
      cx.notify();
    });
  }

  /** Matched repos, best first. Empty query keeps the scan's order. */
  rows() {
    const query = this.query.trim();
    if (!query) return this.repos.map((repo) => ({ repo, score: 0, highlights: [] }));
    const hits = [];
    for (const repo of this.repos) {
      const match = rank(query, repo.name, repo.rel || repo.name);
      if (match) hits.push({ repo, score: match.score, highlights: match.highlights });
    }
    const recent = recentMap();
    hits.sort(
      (a, b) =>
        b.score - a.score ||
        (recent[b.repo.key] ?? 0) - (recent[a.repo.key] ?? 0) ||
        a.repo.name.localeCompare(b.repo.name) ||
        a.repo.where.localeCompare(b.repo.where),
    );
    return hits;
  }

  visibleRows() {
    return this.rows().slice(0, MAX_ROWS);
  }

  rowAt(index) {
    const rows = this.visibleRows();
    return rows[Math.max(0, Math.min(index ?? 0, rows.length - 1))];
  }

  go(entry, cx) {
    if (!entry) return;
    const { repo } = entry;
    const space = spaceForRepo(repo, spaces(), this.homes);
    remember(repo.key);
    this.close();
    try {
      if (space) run("space.select", { id: space.id });
      else run("space.new", { name: repo.name, folder: repo.path, machine: repo.machine ?? "" });
    } catch (err) {
      this.problems = [`Could not open ${repo.name}: ${message(err)}`];
      if (cx) cx.notify();
    }
  }

  /** Name text split into matched and unmatched runs, for the accent highlight. */
  segments(name, highlights) {
    const marked = new Set(highlights);
    const runs = [];
    let text = "";
    let lit = null;
    for (let i = 0; i < name.length; i++) {
      const on = marked.has(i);
      if (lit !== null && on !== lit) {
        runs.push({ text, lit });
        text = "";
      }
      lit = on;
      text += name[i];
    }
    if (text) runs.push({ text, lit });
    return runs;
  }

  render(cx) {
    const t = theme();
    const all = this.rows();
    const shown = all.slice(0, MAX_ROWS);
    const query = this.query.trim();

    // Opens on the repo of the space you are in, the way the tab picker does.
    if (this.at === null) {
      const current = spaces().find((s) => s.active);
      const here = current && !query ? shown.findIndex((e) => spaceForRepo(e.repo, [current], this.homes)) : -1;
      this.at = here > 0 ? here : 0;
    }
    this.at = Math.max(0, Math.min(this.at, shown.length - 1));
    const sel = shown[this.at];

    // One strip at a fixed y per row; the scroll moves only as far as it must to
    // keep the selection in view, so the arrows cannot run it off the list. The
    // list's height is stated, never measured: its rows are absolute once they
    // scroll, so a measured height would be zero and collapse the whole strip.
    const total = shown.length * ROW_H;
    const height = Math.max(ROW_H, Math.min(LIST_CAP, total || ROW_H));
    const fixed = total > height;
    const maxScroll = Math.max(0, total - height);
    this.scroll = Math.max(0, Math.min(this.scroll, maxScroll));
    const top = this.at * ROW_H;
    if (top < this.scroll) this.scroll = top;
    if (top + ROW_H > this.scroll + height) this.scroll = top + ROW_H - height;
    const visible = (i) => !fixed || (i * ROW_H + ROW_H > this.scroll && i * ROW_H < this.scroll + height);
    const place = (el, i) =>
      fixed ? el.absolute().left(0).right(0).top(i * ROW_H - this.scroll) : el;

    const openSpace = (repo) => spaceForRepo(repo, spaces(), this.homes);

    const row = (entry, i) => {
      const { repo, highlights } = entry;
      const space = openSpace(repo);
      const on = i === this.at;
      // One level is enough to tell two repos of the same name apart; the full
      // path lives in the status line below the list.
      const parent = baseOf(parentPath(repo.path));
      return h_flex()
        .id(`rs-${repo.key}`)
        .mx(4)
        .px(10)
        .h(ROW_H)
        .rounded(7)
        .gap(10)
        .items_center()
        .cursor_pointer()
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.go(entry))
        .child(div().w(8).flex_none().text_color(space ? t.accent : t.dim).child(space ? "●" : "·"))
        .child(
          h_flex()
            .min_w(0)
            .flex_1()
            .overflow_hidden()
            .when(on, (el) => el.font_semibold())
            .text_color(t.foreground)
            .children(
              [
                parent ? div().flex_none().text_color(t.dim).child(`${parent}/`) : null,
                ...this.segments(repo.name, highlights).map((run) =>
                  div().flex_none().when(run.lit, (el) => el.text_color(t.accent)).child(run.text),
                ),
              ].filter(Boolean),
            ),
        )
        .when(space, (el) => el.child(div().flex_none().text_size(10).text_color(t.accent).child("open")))
        .when(repo.machine, (el) => el.child(div().flex_none().text_size(10).text_color(t.muted).child(repo.machine)));
    };

    const hints = [
      this.scanning ? "scanning…" : null,
      all.length > MAX_ROWS ? `${shown.length} of ${all.length} — keep typing` : null,
      sel ? "↵ switch" : null,
      "ctrl+r rescan",
      "esc",
    ].filter(Boolean);

    const selectedPath = sel
      ? `${sel.repo.machine ? `${sel.repo.machine}:` : ""}${shortenHome(sel.repo.path, sel.repo.home)}`
      : null;

    const empty = () => {
      if (this.scanning && !this.repos.length)
        return h_flex()
          .p(12)
          .gap(8)
          .items_center()
          .text_color(t.dim)
          .child(svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().spin(900))
          .child("Scanning your search dirs…");
      if (!this.repos.length)
        return v_flex()
          .p(12)
          .gap(4)
          .text_color(t.dim)
          .child("No git repos found.")
          .child(
            div()
              .text_size(11.5)
              .child(`Add search_dirs to ${this.configPath ?? "~/.config/herdr-app/repo-switcher.json"}`),
          );
      return div().p(12).text_color(t.dim).child(`No repo matches “${query}”.`);
    };

    return v_flex()
      .id("repo-switcher")
      .track_focus(this.handle)
      .w_full()
      .h_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (k === "down") this.at = shown.length ? (this.at + 1) % shown.length : 0;
        else if (k === "up") this.at = shown.length ? (this.at + shown.length - 1) % shown.length : 0;
        else if (k === "r" && e.modifiers.control) this.refresh(cx);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        h_flex()
          .items_center()
          .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Switch to repo"))
          .child(
            div()
              .id("repo-switcher-esc")
              .px(6)
              .py(2)
              .rounded(5)
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => this.close())
              .child("Esc"),
          ),
      )
      .child(
        h_flex()
          .h(36)
          .flex_none()
          .px(10)
          .gap(8)
          .items_center()
          .rounded(9)
          .border_1()
          .border_color(t.accent)
          .bg(t.background)
          .child(svg("mods/workspace-chrome/search.svg").size(15).text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)),
      )
      .child(
        v_flex()
          .id("rs-list")
          .relative()
          .flex_none()
          .h(height)
          .min_h(0)
          .when(!shown.length, (el) => el.child(empty()))
          .when(fixed, (el) =>
            el.overflow_hidden().on_scroll_wheel((e, cx) => {
              this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, maxScroll));
              // The selection follows the wheel, so the next frame stays put.
              while (this.at < shown.length - 1 && this.at * ROW_H < this.scroll) this.at++;
              while (this.at > 0 && this.at * ROW_H + ROW_H > this.scroll + height) this.at--;
              cx.notify();
            }),
          )
          .children(shown.map((entry, i) => (visible(i) ? place(row(entry, i), i) : null)).filter(Boolean)),
      )
      .child(
        h_flex()
          .flex_none()
          .px(2)
          .gap(8)
          .items_center()
          .text_size(11)
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_color(t.muted)
              .child(selectedPath ?? (this.created ? `Wrote ${this.configPath}` : "")),
          )
          .child(div().flex_none().text_color(t.dim).child(hints.join(" · "))),
      )
      .when(this.problems.length, (el) =>
        el.child(
          div()
            .flex_none()
            .truncate()
            .text_size(11)
            .text_color(t.blocked)
            .child(
              this.problems.length > 1
                ? `${this.problems[0]} (+${this.problems.length - 1} more)`
                : this.problems[0],
            ),
        ),
      );
  }
}
