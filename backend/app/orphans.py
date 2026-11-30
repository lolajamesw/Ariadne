"""Orphans (spec section 10): saved work whose target no longer exists after the repo was updated.

Nothing is rewritten when a repo updates. Orphans are *computed* against the current model every time, so anything that
still resolves keeps working exactly as before, and an item that comes back (the element returns) stops being an orphan.
Renames count as a remove plus an add in the demo.
"""
from __future__ import annotations
from typing import Optional

from . import annotations as A, flows, overlays


class Checker:
    """Existence of diagram ids and element ids (nodes, links, flowchart steps) in the generated model."""
    def __init__(self, model: dict, v):
        self.model, self.v = model, v
        self._diagrams: dict[str, Optional[dict]] = {}
        self._index: Optional[tuple[set, set]] = None

    def diagram(self, did: str) -> Optional[dict]:
        if did not in self._diagrams:
            d = self.v.diagrams.get(did)
            if d is None and did.startswith(("flow:", "calls:")):
                try:
                    d = flows.build(self.model, self.v, did)
                except Exception:  # noqa: BLE001  (the function is gone or has no flowchart any more)
                    d = None
            self._diagrams[did] = d
        return self._diagrams[did]

    def _static(self) -> tuple[set, set]:
        if self._index is None:
            nodes, edges = set(), set()
            for d in self.v.diagrams.values():
                nodes |= {n["id"] for n in d["nodes"]}
                nodes |= {g["id"] for g in d.get("groups", [])}
                edges |= {e["id"] for e in d["edges"]}
            m = self.model
            nodes |= set(m["files"]) | set(m["classes"]) | set(m["functions"]) | set(self.v.components)
            self._index = (nodes, edges)
        return self._index

    def node(self, eid: str) -> bool:
        if eid.startswith("new:"):      # created by an overlay operation, not by the generated model
            return True
        if "#" in eid:                  # a flowchart step: look inside that function's flowchart
            fid = eid.split("#", 1)[0]
            d = self.diagram(f"flow:{fid}")
            return bool(d and any(n["id"] == eid for n in d["nodes"]))
        return eid in self._static()[0]

    def link(self, eid: str) -> bool:
        """A link exists when the generated model has that edge, or when both of its ends still exist (call graphs and flowcharts
        are built per function, so an edge can sit in a diagram centred on a different function than its source)."""
        if eid in self._static()[1]:
            return True
        ends = A.edge_ends(eid)
        return len(ends) == 2 and all(self.node(e) for e in ends)

    def diagram_exists(self, did: str) -> bool:
        return self.diagram(did) is not None


def _ops_orphans(kind: str, owner_id: str, name: str, ops: list[dict], base_for, start_view) -> list[dict]:
    """Operations that no longer apply: applied against the generated diagram of each scope diagram, the skipped ones."""
    out, seen = [], set()
    for did in overlays.scope(ops):
        base = base_for(did)
        if base is None:
            for n, op in enumerate(ops):
                if op["diagram"] == did:
                    out.append(_op_row(kind, owner_id, name, n, op, "diagram no longer exists"))
            continue
        res = overlays.apply_ops(start_view(base), ops)
        for sk in res.get("overlay", {}).get("skipped", []):
            if sk["n"] not in seen:
                seen.add(sk["n"])
                out.append(_op_row(kind, owner_id, name, sk["n"], ops[sk["n"]], sk["why"]))
    return sorted(out, key=lambda r: (r["ownerId"], r["index"]))


def _op_row(kind: str, owner_id: str, name: str, n: int, op: dict, why: str) -> dict:
    return {"kind": kind, "ownerId": owner_id, "ownerName": name, "index": n, "diagram": op["diagram"], "op": op["op"],
            "target": op.get("id") or op.get("ids") or [op.get("source"), op.get("target")], "why": why}


def find(model: dict, v, comments: dict, notes: dict, amendments: list[dict], plans: list[dict]) -> dict:
    ck = Checker(model, v)
    # ---- operations ----
    ops_rows: list[dict] = []
    amend_ops = [o for a in amendments for o in a["ops"]]
    owner_of = [(a["id"], a["name"], i) for a in amendments for i in range(len(a["ops"]))]
    rows = _ops_orphans("amendment", "", "", amend_ops, ck.diagram, lambda b: b)
    for r in rows:   # map the position in the combined list back to the amendment that owns it
        aid, aname, i = owner_of[r["index"]]
        ops_rows.append({**r, "ownerId": aid, "ownerName": aname, "index": i})
    for p in plans:
        # a plan sits on top of the current diagram (generated + amendments)
        def base_cur(b, _ops=amend_ops):
            return overlays.apply_ops(b, _ops)
        ops_rows += _ops_orphans("plan", p["id"], p["name"], p["ops"], ck.diagram, base_cur)

    # ---- comments, notes, tags ----
    def target_ok(t: dict) -> bool:
        ttype, tid = t["target"]["type"], t["target"]["id"]
        if ttype == "node":
            return ck.node(tid)
        if ttype == "link":
            return ck.link(tid)
        return ck.diagram_exists(tid)

    threads = [{**t, "why": "its target no longer exists"} for t in comments.get("threads", {}).values() if not target_ok(t)]
    note_rows = [{"id": eid, "text": n["text"], "why": "its element no longer exists"} for eid, n in notes.get("notes", {}).items() if not ck.node(eid)]
    tag_rows = [{"id": eid, "tags": t, "why": "its element no longer exists"} for eid, t in notes.get("tags", {}).items() if not ck.node(eid)]
    return {"ops": ops_rows, "comments": sorted(threads, key=lambda t: t["createdAt"]), "notes": sorted(note_rows, key=lambda r: r["id"]),
            "tags": sorted(tag_rows, key=lambda r: r["id"]),
            "count": len(ops_rows) + len(threads) + len(note_rows) + len(tag_rows)}


def remove_ops(items: list[dict], owner_id: str, indexes: set[int]) -> list[dict]:
    """Drop operations (by position) from one amendment or plan record; used when the user clears orphans."""
    for it in items:
        if it["id"] == owner_id:
            it["ops"] = [o for i, o in enumerate(it["ops"]) if i not in indexes]
    return items
