"""Comments, notes and tags (spec section 8). Pure functions over plain dicts so they are testable without FastAPI.

Storage shapes (see storage.py, spec section 11):
  comments.json  {"threads": {<threadId>: {id, target:{type,id}, plan, status, createdAt, resolvedAt?, comments:[{id,text,createdAt}]}}}
  notes.json     {"notes": {<elementId>: {text, updatedAt}}, "tags": {<elementId>: [tag, ...]}}

There is no identity in the demo, so comments carry timestamps but no author.
`plan` is None for global comments (written outside a plan, including in amendment mode). Comments written while a
plan is active carry that plan id and are only visible in it (Part 5 sets it; the plumbing is here already).
Notes and tags follow the element they are attached to, so they are never plan-scoped.
"""
from __future__ import annotations
import re
import uuid
from datetime import datetime, timezone
from typing import Optional

TARGET_TYPES = ("node", "link", "diagram")
PRESET_TAGS = ["deprecated", "needs refactor", "entry point", "public API", "legacy", "needs tests"]
MAX_TEXT, MAX_TAG, MAX_TAGS = 4000, 30, 12


class AnnotationError(ValueError):
    pass


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


def clean_text(text) -> str:
    t = (text or "").strip() if isinstance(text, str) else ""
    if not t:
        raise AnnotationError("Text cannot be empty")
    if len(t) > MAX_TEXT:
        raise AnnotationError(f"Text is longer than {MAX_TEXT} characters")
    return t


def empty_comments() -> dict:
    return {"threads": {}}


def empty_notes() -> dict:
    return {"notes": {}, "tags": {}}


# ---------------------------------------------------------------- comments
def new_thread(data: dict, target: dict, text: str, plan: Optional[str] = None) -> dict:
    ttype, tid = (target or {}).get("type"), (target or {}).get("id")
    if ttype not in TARGET_TYPES or not isinstance(tid, str) or not tid:
        raise AnnotationError("A comment needs a target: a node, a link or a diagram")
    ts = now()
    thread = {"id": _uid("t"), "target": {"type": ttype, "id": tid}, "plan": plan or None, "status": "open",
              "createdAt": ts, "comments": [{"id": _uid("c"), "text": clean_text(text), "createdAt": ts}]}
    data.setdefault("threads", {})[thread["id"]] = thread
    return thread


def _thread(data: dict, thread_id: str) -> dict:
    t = data.get("threads", {}).get(thread_id)
    if not t:
        raise KeyError(thread_id)
    return t


def reply(data: dict, thread_id: str, text: str) -> dict:
    t = _thread(data, thread_id)
    t["comments"].append({"id": _uid("c"), "text": clean_text(text), "createdAt": now()})
    return t


def set_status(data: dict, thread_id: str, status: str) -> dict:
    if status not in ("open", "resolved"):
        raise AnnotationError("Status must be 'open' or 'resolved'")
    t = _thread(data, thread_id)
    t["status"] = status
    if status == "resolved":
        t["resolvedAt"] = now()
    else:
        t.pop("resolvedAt", None)
    return t


def visible_threads(data: dict, plan: Optional[str]) -> list[dict]:
    """Global comments are visible everywhere; plan comments only inside their own plan."""
    out = [t for t in data.get("threads", {}).values() if t.get("plan") in (None, plan)]
    return sorted(out, key=lambda t: (t["createdAt"], t["id"]))


# ---------------------------------------------------------------- notes and tags
def set_note(notes: dict, element_id: str, text: str) -> None:
    text = (text or "").strip()
    if len(text) > MAX_TEXT * 2:
        raise AnnotationError("Note is too long")
    if text:
        notes.setdefault("notes", {})[element_id] = {"text": text, "updatedAt": now()}
    else:
        notes.setdefault("notes", {}).pop(element_id, None)


def clean_tags(tags) -> list[str]:
    out, seen = [], set()
    for raw in tags or []:
        t = re.sub(r"\s+", " ", str(raw)).strip()[:MAX_TAG]
        if t and t.lower() not in seen:
            seen.add(t.lower())
            out.append(t)
    return out[:MAX_TAGS]


def set_tags(notes: dict, element_id: str, tags) -> None:
    tags = clean_tags(tags)
    if tags:
        notes.setdefault("tags", {})[element_id] = tags
    else:
        notes.setdefault("tags", {}).pop(element_id, None)


# ---------------------------------------------------------------- roll-up (open-comment badges)
def ancestors(v, eid: str) -> list[str]:
    """Parents of an element up to the overview. A flowchart step ('func:...#1.c0') rolls up through its function."""
    cur = eid.split("#", 1)[0] if "#" in eid else v.parents.get(eid)
    out, seen = [], set()
    while cur and cur not in seen:
        seen.add(cur)
        out.append(cur)
        cur = v.parents.get(cur)
    return out


def lineage(v, eid: str) -> list[str]:
    return [eid] + ancestors(v, eid)


def edge_ends(edge_id: str) -> list[str]:
    """Edge ids look like 'a->b:kind' (levels, call graphs) or 'src->dst:label' (flowcharts)."""
    if "->" not in edge_id:
        return []
    src, rest = edge_id.split("->", 1)
    return [src, rest.rsplit(":", 1)[0]]


def diagram_owner(v, did: str) -> Optional[str]:
    """The element a diagram-level comment rolls up to: the function for Level 2 diagrams, else the component."""
    if did.startswith(("flow:", "calls:")):
        return did.split(":", 1)[1]
    d = v.diagrams.get(did)
    return d.get("compId") if d else None


def compute_counts(threads: list[dict], v) -> dict[str, dict]:
    """element id -> {ownOpen, ownResolved, subOpen, subResolved}.
    own = threads on the element itself; sub = threads on anything below it (or on a link or diagram belonging to it)."""
    counts: dict[str, dict] = {}

    def bump(eid: str, kind: str, st: str):
        c = counts.setdefault(eid, {"ownOpen": 0, "ownResolved": 0, "subOpen": 0, "subResolved": 0})
        c[kind + st] += 1

    for t in threads:
        st = "Open" if t["status"] == "open" else "Resolved"
        ttype, tid = t["target"]["type"], t["target"]["id"]
        if ttype == "node":
            bump(tid, "own", st)
            for a in ancestors(v, tid):
                bump(a, "sub", st)
        elif ttype == "link":
            touched = []
            for end in edge_ends(tid):
                touched += lineage(v, end)
            for x in dict.fromkeys(touched):
                bump(x, "sub", st)
        else:  # diagram
            owner = diagram_owner(v, tid)
            for x in (lineage(v, owner) if owner else []):
                bump(x, "sub", st)
    return counts


def search_annotations(threads: list[dict], notes: dict) -> dict[str, dict]:
    """element id -> {text, open, userTags} for the search index. Link comments are filed under the link's source."""
    out: dict[str, dict] = {}

    def slot(eid: str) -> dict:
        return out.setdefault(eid, {"text": [], "open": 0, "userTags": []})

    for t in threads:
        ttype, tid = t["target"]["type"], t["target"]["id"]
        eid = tid if ttype == "node" else (edge_ends(tid) or [None])[0] if ttype == "link" else None
        if not eid:
            continue
        s = slot(eid)
        s["text"] += [c["text"] for c in t["comments"]]
        s["open"] += 1 if t["status"] == "open" else 0
    for eid, n in notes.get("notes", {}).items():
        slot(eid)["text"].append(n["text"])
    for eid, tags in notes.get("tags", {}).items():
        slot(eid)["userTags"] = list(tags)
    for s in out.values():
        s["text"] = " ".join(s["text"])
    return out
