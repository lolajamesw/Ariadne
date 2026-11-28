"""Export / import of annotations and drafts (spec section 11) and the all-diagrams Mermaid document (section 6).

A bundle holds what people added on top of the model: amendments, plans, comments, notes and tags. It does not hold the
parsed model, so it can be imported into another copy of the app that has analyzed the same repository.
"""
from __future__ import annotations
import copy
import uuid
from typing import Optional

from . import annotations as A, levels, mermaid, overlays

FORMAT, VERSION = "ariadne-bundle", 1


class BundleError(ValueError):
    pass


def export_bundle(meta: dict, amendments: list[dict], plans: list[dict], comments: dict, notes: dict) -> dict:
    return {"format": FORMAT, "version": VERSION, "exportedAt": A.now(),
            "repo": {"owner": meta["owner"], "repo": meta["repo"], "commit": meta.get("commit")},
            "amendments": amendments, "plans": plans, "comments": list(comments.get("threads", {}).values()),
            "notes": notes.get("notes", {}), "tags": notes.get("tags", {})}


def _check(bundle) -> None:
    if not isinstance(bundle, dict) or bundle.get("format") != FORMAT:
        raise BundleError("This is not an Ariadne bundle")
    if bundle.get("version") != VERSION:
        raise BundleError(f"Unsupported bundle version {bundle.get('version')} (this app reads version {VERSION})")


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def import_bundle(bundle: dict, amendments: list[dict], plans: list[dict], comments: dict, notes: dict,
                  replace: bool = False) -> tuple[list[dict], list[dict], dict, dict, dict]:
    """Merge (default) or replace. Returns the new state plus a report. Existing items are never altered by a merge,
    except that a bundle's note or tag for an element wins over the local one."""
    _check(bundle)
    report = {"amendments": 0, "plans": 0, "threads": 0, "notes": 0, "tags": 0, "skipped": [], "mode": "replace" if replace else "merge"}
    amendments = [] if replace else copy.deepcopy(amendments)
    plans = [] if replace else copy.deepcopy(plans)
    comments = {"threads": {}} if replace else copy.deepcopy(comments)
    notes = {"notes": {}, "tags": {}} if replace else copy.deepcopy(notes)

    for a in bundle.get("amendments", []):
        try:
            ops = overlays.validate_ops(a.get("ops", []))
        except overlays.OverlayError as e:
            report["skipped"].append(f"amendment '{a.get('name')}': {e}"); continue
        same = next((x for x in amendments if x["id"] == a.get("id")), None)
        if same is not None and same["ops"] == ops:
            continue
        aid = a["id"] if same is None and isinstance(a.get("id"), str) else _uid("a")
        amendments.append({"id": aid, "name": str(a.get("name") or "Imported amendment"), "createdAt": a.get("createdAt") or A.now(), "ops": ops})
        report["amendments"] += 1

    plan_map: dict[str, str] = {}
    for p in bundle.get("plans", []):
        try:
            ops = overlays.validate_ops(p.get("ops", []))
        except overlays.OverlayError as e:
            report["skipped"].append(f"plan '{p.get('name')}': {e}"); continue
        pid = p.get("id") if isinstance(p.get("id"), str) else _uid("p")
        existing = next((x for x in plans if x["id"] == pid), None)
        if existing is not None:
            if existing["ops"] == ops:
                plan_map[pid] = pid; continue
            new_id = _uid("p")
            plan_map[pid], pid = new_id, new_id
        else:
            plan_map[pid] = pid
        ts = A.now()
        plans.append({"id": pid, "name": str(p.get("name") or "Imported plan"), "description": str(p.get("description") or ""),
                      "createdAt": p.get("createdAt") or ts, "updatedAt": p.get("updatedAt") or ts, "ops": ops})
        report["plans"] += 1

    known_plans = {p["id"] for p in plans}
    for t in bundle.get("comments", []):
        try:
            tgt = t["target"]
            if tgt["type"] not in A.TARGET_TYPES or not isinstance(tgt["id"], str) or not t["comments"]:
                raise KeyError
            for c in t["comments"]:
                A.clean_text(c["text"])
        except (KeyError, TypeError, A.AnnotationError):
            report["skipped"].append("a malformed comment thread"); continue
        if t.get("id") in comments["threads"]:
            continue
        plan: Optional[str] = t.get("plan")
        if plan:
            plan = plan_map.get(plan, plan)
            if plan not in known_plans:
                report["skipped"].append(f"a comment written inside plan {t.get('plan')}, which is not in the bundle"); continue
        th = {"id": t["id"], "target": {"type": tgt["type"], "id": tgt["id"]}, "plan": plan or None,
              "status": "resolved" if t.get("status") == "resolved" else "open", "createdAt": t.get("createdAt") or A.now(),
              "comments": [{"id": c.get("id") or _uid("c"), "text": c["text"].strip(), "createdAt": c.get("createdAt") or A.now()} for c in t["comments"]]}
        if th["status"] == "resolved" and t.get("resolvedAt"):
            th["resolvedAt"] = t["resolvedAt"]
        comments["threads"][th["id"]] = th
        report["threads"] += 1

    for eid, n in (bundle.get("notes") or {}).items():
        if isinstance(n, dict) and isinstance(n.get("text"), str) and n["text"].strip():
            notes["notes"][eid] = {"text": n["text"].strip(), "updatedAt": n.get("updatedAt") or A.now()}
            report["notes"] += 1
    for eid, tags in (bundle.get("tags") or {}).items():
        clean = A.clean_tags(tags)
        if clean:
            notes["tags"][eid] = clean
            report["tags"] += 1
    return amendments, plans, comments, notes, report


def mermaid_document(model: dict, v, amendments: list[dict], plans: dict, view: str = "current", expanded: Optional[set] = None) -> str:
    """Every diagram (overview, file maps, UML, sub-component views) of the effective model as one Markdown file of Mermaid blocks.
    Stable order and no styling, so it diffs cleanly in a repository (spec section 6). Function flowcharts are exported per diagram view."""
    meta = model["meta"]
    out = [f"# {meta['owner']}/{meta['repo']}", "", f"Commit: `{meta.get('commit', '')}`  ", f"View: `{view}`", ""]
    order = sorted(v.diagrams, key=lambda i: (i != levels.OVERVIEW_ID, i))
    for did in order:
        d = overlays.effective(v.diagrams[did], amendments, view, plans)
        out += [f"## {d['title']}", "", f"`{did}`", "", "```mermaid", mermaid.to_mermaid(d, expanded).rstrip("\n"), "```", ""]
    return "\n".join(out)
