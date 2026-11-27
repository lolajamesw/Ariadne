"""JSON-file persistence: one folder per repo under data/ (spec section 11)."""
from __future__ import annotations
import json, os, shutil, tempfile
from pathlib import Path
from typing import Any
from . import config


def repo_key(owner: str, repo: str) -> str:
    return f"{owner}__{repo}"


def repo_dir(owner: str, repo: str) -> Path:
    return config.DATA_DIR / repo_key(owner, repo)


def read_json(path: Path, default: Any = None) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def write_json(path: Path, data: Any) -> None:
    """Atomic write so a crash or cancel never leaves a half-written file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=1, sort_keys=True, ensure_ascii=False)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def load_model(owner: str, repo: str) -> dict | None:
    return read_json(repo_dir(owner, repo) / "model.json")


def save_model(owner: str, repo: str, model: dict) -> None:
    write_json(repo_dir(owner, repo) / "model.json", model)


def load_comments(owner: str, repo: str) -> dict:
    return read_json(repo_dir(owner, repo) / "comments.json") or {"threads": {}}


def save_comments(owner: str, repo: str, data: dict) -> None:
    write_json(repo_dir(owner, repo) / "comments.json", data)


def load_notes(owner: str, repo: str) -> dict:
    """notes.json holds notes and user tags, both keyed by stable element id."""
    return read_json(repo_dir(owner, repo) / "notes.json") or {"notes": {}, "tags": {}}


def save_notes(owner: str, repo: str, data: dict) -> None:
    write_json(repo_dir(owner, repo) / "notes.json", data)


def load_amendments(owner: str, repo: str) -> list[dict]:
    """amendments.json: {"amendments": [...]} in creation order; each applies to the shared base diagram."""
    return (read_json(repo_dir(owner, repo) / "amendments.json") or {}).get("amendments", [])


def save_amendments(owner: str, repo: str, items: list[dict]) -> None:
    write_json(repo_dir(owner, repo) / "amendments.json", {"amendments": items})


def _plan_path(owner: str, repo: str, plan_id: str) -> Path:
    if not plan_id.replace("_", "").isalnum():   # ids are used as file names
        raise ValueError("Bad plan id")
    return repo_dir(owner, repo) / "plans" / f"{plan_id}.json"


def load_plan(owner: str, repo: str, plan_id: str) -> dict | None:
    return read_json(_plan_path(owner, repo, plan_id))


def save_plan(owner: str, repo: str, plan: dict) -> None:
    write_json(_plan_path(owner, repo, plan["id"]), plan)


def delete_plan(owner: str, repo: str, plan_id: str) -> bool:
    p = _plan_path(owner, repo, plan_id)
    if not p.exists():
        return False
    p.unlink()
    return True


def list_plans(owner: str, repo: str) -> list[dict]:
    d = repo_dir(owner, repo) / "plans"
    plans = [read_json(f) for f in sorted(d.glob("*.json"))] if d.exists() else []
    return sorted((p for p in plans if p), key=lambda p: (p["createdAt"], p["id"]))


def list_repos() -> list[dict]:
    out = []
    if not config.DATA_DIR.exists():
        return out
    for d in sorted(config.DATA_DIR.iterdir()):
        m = read_json(d / "model.json") if d.is_dir() and not d.name.startswith("_") else None
        if m:
            out.append(m["meta"])
    return out


def delete_repo(owner: str, repo: str) -> None:
    shutil.rmtree(repo_dir(owner, repo), ignore_errors=True)


def settings() -> dict:
    defaults = {"nodeCeiling": config.DEFAULT_NODE_CEILING, "leaveDiagram": "ask", "theme": "light"}
    return {**defaults, **(read_json(config.DATA_DIR / "settings.json", {}) or {})}


def save_settings(s: dict) -> dict:
    s = dict(s)
    if "nodeCeiling" in s:
        s["nodeCeiling"] = max(config.MIN_NODE_CEILING, min(config.MAX_NODE_CEILING, int(s["nodeCeiling"])))
    merged = {**settings(), **s}
    write_json(config.DATA_DIR / "settings.json", merged)
    return merged
