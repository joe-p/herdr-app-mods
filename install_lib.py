#!/usr/bin/env python3
"""Shared installer logic for the Herdr mods in this repo."""

from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Sequence

REPO_ROOT = Path(__file__).resolve().parent


class InstallError(Exception):
    def __init__(self, message: str, exit_code: int = 1) -> None:
        super().__init__(message)
        self.exit_code = exit_code


@dataclass(frozen=True)
class ModSpec:
    source: str
    dest: str
    key_env: str
    default_key: str
    label: str
    binding: Callable[[str], Any]
    matches: Callable[[Any, str], bool]
    binding_label: Callable[[str], str]


MODS: tuple[ModSpec, ...] = (
    ModSpec(
        source="herdr-app-gh",
        dest="gh-prs",
        key_env="GH_PRS_KEY",
        default_key="cmd-shift-g",
        label="the GitHub panel",
        binding=lambda node_id: {
            "command": "layout.toggle",
            "args": {"id": node_id},
        },
        matches=lambda value, node_id: isinstance(value, dict)
        and value.get("command") == "layout.toggle"
        and isinstance(value.get("args"), dict)
        and value["args"].get("id") == node_id,
        binding_label=lambda node_id: f"layout.toggle {node_id}",
    ),
    ModSpec(
        source="herdr-app-ports",
        dest="ports",
        key_env="PORTS_KEY",
        default_key="cmd-shift-f",
        label="port forwarding",
        binding=lambda _node_id: {"command": "mod.open", "args": {"name": "ports"}},
        matches=lambda value, _node_id: value == "mod.open:ports"
        or (
            isinstance(value, dict)
            and value.get("command") == "mod.open"
            and isinstance(value.get("args"), dict)
            and value["args"].get("name") == "ports"
        ),
        binding_label=lambda _node_id: "mod.open:ports",
    ),
    ModSpec(
        source="herdr-app-switcher",
        dest="repo-switcher",
        key_env="REPO_SWITCHER_KEY",
        default_key="cmd-shift-o",
        label="repo switcher",
        binding=lambda _node_id: "mod.open:repo-switcher",
        matches=lambda value, _node_id: value == "mod.open:repo-switcher"
        or (
            isinstance(value, dict)
            and value.get("command") == "mod.open"
            and isinstance(value.get("args"), dict)
            and value["args"].get("name") == "repo-switcher"
        ),
        binding_label=lambda _node_id: "mod.open:repo-switcher",
    ),
)


def write_json(path: Path, data: Any) -> None:
    mode = stat.S_IMODE(path.stat().st_mode) if path.exists() else 0o644
    fd, tmp_name = tempfile.mkstemp(
        dir=path.parent, prefix=f".{path.name}.", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
        os.chmod(tmp_name, mode)
        os.replace(tmp_name, path)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except FileNotFoundError:
            pass
        raise


def find_node(node: Any, predicate: Callable[[dict[str, Any]], bool]) -> dict[str, Any] | None:
    if not isinstance(node, dict):
        return None
    if predicate(node):
        return node
    children = node.get("children")
    if isinstance(children, list):
        for child in children:
            found = find_node(child, predicate)
            if found is not None:
                return found
    return None


def ensure_gh_layout(layout_file: Path, mod: str) -> str:
    try:
        root = json.loads(layout_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise InstallError(f"could not read {layout_file}: {error}") from error

    existing = find_node(
        root,
        lambda node: isinstance(node.get("content"), dict)
        and node["content"].get("mod") == mod,
    )
    if existing is not None:
        return str(existing.get("id") or mod)

    def is_panel_row(node: dict[str, Any]) -> bool:
        children = node.get("children")
        return (
            node.get("type") == "row"
            and isinstance(children, list)
            and any(isinstance(child, dict) and child.get("id") == "panel" for child in children)
        )

    work_body = find_node(root, lambda node: node.get("id") == "work-body")
    if work_body is None:
        work_body = find_node(root, is_panel_row)
    if work_body is None or not isinstance(work_body.get("children"), list):
        raise InstallError(
            f'Could not find a row with the right panel (id "panel") in {layout_file}. '
            f"Add the {mod} block by hand, or re-run with --no-layout.",
            exit_code=2,
        )

    children = work_body["children"]
    panel_at = next(
        (
            index
            for index, child in enumerate(children)
            if isinstance(child, dict) and child.get("id") == "panel"
        ),
        -1,
    )
    block = {
        "id": mod,
        "type": "block",
        "hidden": True,
        "size": {"px": 368},
        "min": 280,
        "max": 900,
        "content": {"mod": mod},
    }
    if panel_at >= 0:
        children.insert(panel_at + 1, block)
    else:
        children.append(block)

    backup = Path(f"{layout_file}.bak-{mod}")
    if not backup.exists():
        shutil.copy2(layout_file, backup)
    write_json(layout_file, root)
    return mod


def update_keys(
    keys_file: Path,
    entries: Sequence[tuple[ModSpec, str, str]],
) -> None:
    try:
        keys = json.loads(keys_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise InstallError(f"could not read {keys_file}: {error}") from error

    global_map = keys.get("global")
    if not isinstance(global_map, dict):
        global_map = {}
        keys["global"] = global_map

    changed = False
    for spec, key, node_id in entries:
        bound = next(
            (
                (bound_key, value)
                for bound_key, value in global_map.items()
                if spec.matches(value, node_id)
            ),
            None,
        )
        if bound is not None:
            print(f"already bound: {bound[0]} -> {spec.binding_label(node_id)}")
            continue
        if key in global_map:
            print(
                f"left {key} alone: it is already bound. "
                f"Set {spec.key_env} to use another key."
            )
            continue
        global_map[key] = spec.binding(node_id)
        changed = True
        print(f"bound {key} -> {spec.binding_label(node_id)}")

    if changed:
        write_json(keys_file, keys)


def print_usage(specs: Sequence[ModSpec], has_gh: bool) -> None:
    names = ", ".join(spec.dest for spec in specs)
    print(f"Install Herdr app mods from this repo: {names}")
    print()
    print("Usage: install.py [--no-key]" + (" [--no-layout]" if has_gh else ""))
    print()
    print("  --no-key      do not modify keys.json")
    if has_gh:
        print("  --no-layout   do not modify layouts/*.json")
    print("  -h, --help    show this help")


def main(selected: Sequence[str] | None = None, argv: Sequence[str] | None = None) -> int:
    if selected is None:
        specs = list(MODS)
    else:
        wanted = set(selected)
        specs = [spec for spec in MODS if spec.source in wanted]
        missing = wanted - {spec.source for spec in specs}
        if missing or not specs:
            print(f"error: unknown mod selection: {', '.join(sorted(missing))}", file=sys.stderr)
            return 2
    has_gh = any(spec.source == "herdr-app-gh" for spec in specs)

    args = list(sys.argv[1:] if argv is None else argv)
    no_key = False
    no_layout = False
    for arg in args:
        if arg == "--no-key":
            no_key = True
        elif arg == "--no-layout":
            if not has_gh:
                print(f"error: unknown argument: {arg}", file=sys.stderr)
                return 2
            no_layout = True
        elif arg in ("-h", "--help"):
            print_usage(specs, has_gh)
            return 0
        else:
            print(f"error: unknown argument: {arg}", file=sys.stderr)
            return 2

    try:
        return install(specs, no_key=no_key, no_layout=no_layout)
    except InstallError as error:
        print(f"error: {error}", file=sys.stderr)
        return error.exit_code


def install(specs: Sequence[ModSpec], *, no_key: bool, no_layout: bool) -> int:
    app_home = Path(
        os.environ.get("HERDR_APP_HOME") or Path.home() / ".config" / "herdr-app"
    )
    mods_dir = app_home / "mods"
    has_gh = any(spec.source == "herdr-app-gh" for spec in specs)
    layout_name = os.environ.get("GH_PRS_LAYOUT", "main")
    layout_file = app_home / "layouts" / f"{layout_name}.json"
    keys_file = app_home / "keys.json"

    if shutil.which("herdr-app") is None:
        raise InstallError("herdr-app is not on PATH; install the Herdr app first.")
    if not app_home.is_dir():
        raise InstallError(
            f"{app_home} does not exist; start Herdr once so it writes its config."
        )

    sources: list[tuple[ModSpec, Path, Path]] = []
    for spec in specs:
        source = REPO_ROOT / spec.source
        dest = mods_dir / spec.dest
        if not (source / "mod.json").is_file():
            raise InstallError(
                f"{source}/mod.json is missing; run this script from the repo checkout."
            )
        if dest.exists() and not dest.is_symlink():
            raise InstallError(
                f"{dest} exists and is not a symlink. Move it aside, then re-run."
            )
        sources.append((spec, source, dest))

    if has_gh and not no_layout and not layout_file.is_file():
        raise InstallError(
            f"{layout_file} does not exist. Set GH_PRS_LAYOUT, or use --no-layout."
        )

    mods_dir.mkdir(parents=True, exist_ok=True)
    for _spec, source, dest in sources:
        if dest.is_symlink():
            dest.unlink()
        dest.symlink_to(source)
        print(f"linked {dest} -> {source}")

    node_ids: dict[str, str] = {}
    for spec in specs:
        if spec.source == "herdr-app-gh":
            if no_layout:
                node_ids[spec.source] = spec.dest
                print(
                    f'skipped the layout; assuming a layout block with id "{spec.dest}"'
                )
            else:
                node_id = ensure_gh_layout(layout_file, spec.dest)
                node_ids[spec.source] = node_id
                print(
                    f'layout block "{node_id}" in {layout_file} '
                    "(hidden; the key shows it)"
                )
        else:
            node_ids[spec.source] = spec.dest

    key_entries: list[tuple[ModSpec, str, str]] = [
        (
            spec,
            os.environ.get(spec.key_env) or spec.default_key,
            node_ids[spec.source],
        )
        for spec in specs
    ]

    if not no_key:
        if keys_file.is_file():
            update_keys(keys_file, key_entries)
        else:
            print("no keys.json yet; bind these keys by hand:")
            for spec, key, node_id in key_entries:
                value = json.dumps(
                    spec.binding(node_id), ensure_ascii=False
                )
                print(f"  {key} -> {value}")

    sys.stdout.flush()
    for _spec, _source, dest in sources:
        result = subprocess.run(["herdr-app", "check", str(dest)], check=False)
        if result.returncode != 0:
            raise InstallError(
                f"herdr-app check failed for {dest}",
                exit_code=result.returncode if result.returncode > 0 else 1,
            )

    if no_key:
        print(f"done. Installed {', '.join(spec.dest for spec in specs)}.")
    elif len(specs) > 1:
        summary = ", ".join(
            f"{key} for {spec.label}" for spec, key, _node_id in key_entries
        )
        print(f"done. Keys: {summary}.")
    else:
        spec, key, _node_id = key_entries[0]
        print(f"done. Press {key} for {spec.label}, or use the command palette.")
    return 0
