"""Edit-mode overlays (spec section 7): operations recorded on stable ids and applied to a generated diagram.

The generated diagram is never modified. An *overlay* is an ordered list of operations; applying it returns a new
diagram dict (the same IR that mermaid.py consumes), so the effective diagram is exported by the same deterministic emitter.
  amendment: applied to everyone, in creation order, no styling
  plan:      applied on top of the current diagram when selected, with `planStatus` markers for distinct styling
Operations are tolerant: one that points at an element that no longer exists is skipped and reported in
d["overlay"]["skipped"] (Part 7 turns that into orphan flagging) instead of failing the whole diagram.
"""
from __future__ import annotations
import copy
from typing import Optional

OPS = ("add_node", "remove_node", "edit_node", "add_link", "remove_link", "edit_link",
       "merge_nodes", "split_node", "resolve_call", "mark_path", "add_group", "remove_group")
LINK_KINDS = ("manual", "manual_dashed", "inherit")
MAX_OPS, MAX_LABEL = 500, 200


class OverlayError(ValueError):
    pass


def _s(op: dict, key: str, required: bool = True, maxlen: int = MAX_LABEL) -> Optional[str]:
    v = op.get(key)
    if v is None or v == "":
        if required:
            raise OverlayError(f"'{op.get('op')}' needs '{key}'")
        return None
    if not isinstance(v, str) or len(v) > maxlen:
        raise OverlayError(f"'{key}' must be text of at most {maxlen} characters")
    return v.strip()


def validate_ops(ops) -> list[dict]:
    """Shape-check operations coming from the client and return clean copies."""
    if not isinstance(ops, list) or len(ops) > MAX_OPS:
        raise OverlayError(f"An overlay is a list of at most {MAX_OPS} operations")
    out = []
    for raw in ops:
        if not isinstance(raw, dict) or raw.get("op") not in OPS:
            raise OverlayError(f"Unknown operation: {raw.get('op') if isinstance(raw, dict) else raw!r}")
        op = {"op": raw["op"], "diagram": _s(raw, "diagram")}
        k = op["op"]
        if k == "add_node":
            op.update(id=_s(raw, "id"), label=_s(raw, "label"), description=_s(raw, "description", False, 2000))
        elif k == "remove_node":
            op.update(id=_s(raw, "id"))
        elif k == "edit_node":
            op.update(id=_s(raw, "id"), label=_s(raw, "label", False), description=_s(raw, "description", False, 2000))
            if "tags" in raw:
                if not isinstance(raw["tags"], list):
                    raise OverlayError("'tags' must be a list")
                op["tags"] = [t.strip() for t in raw["tags"] if isinstance(t, str) and t.strip()][:12]
        elif k == "add_link":
            kind = raw.get("kind") or "manual"
            if kind not in LINK_KINDS:
                raise OverlayError(f"Link kind must be one of {', '.join(LINK_KINDS)}")
            op.update(source=_s(raw, "source"), target=_s(raw, "target"), kind=kind, label=_s(raw, "label", False) or "")
        elif k == "remove_link":
            op.update(id=_s(raw, "id"))
        elif k == "edit_link":
            kind = raw.get("kind")
            if kind is not None and kind not in LINK_KINDS:
                raise OverlayError(f"Link kind must be one of {', '.join(LINK_KINDS)}")
            op.update(id=_s(raw, "id"), label=raw.get("label") if isinstance(raw.get("label"), str) else None, kind=kind)
        elif k == "merge_nodes":
            ids = raw.get("ids")
            if not isinstance(ids, list) or len(set(ids)) < 2 or not all(isinstance(i, str) for i in ids):
                raise OverlayError("Merging needs at least two different nodes")
            op.update(ids=list(dict.fromkeys(ids)), id=_s(raw, "id"), label=_s(raw, "label"))
        elif k == "split_node":
            parts = raw.get("parts")
            if not isinstance(parts, list) or len(parts) != 2:
                raise OverlayError("Splitting creates exactly two nodes")
            clean = []
            for p in parts:
                if not isinstance(p, dict):
                    raise OverlayError("Each part needs an id and a label")
                clean.append({"id": _s(p, "id"), "label": _s(p, "label"),
                              "edges": [e for e in p.get("edges", []) if isinstance(e, str)],
                              "members": [m for m in p.get("members", []) if isinstance(m, str)]})
            op.update(id=_s(raw, "id"), parts=clean)
        elif k == "resolve_call":
            op.update(id=_s(raw, "id"), target=_s(raw, "target", False), label=_s(raw, "label", False))
        elif k == "add_group":
            ids = raw.get("ids")
            if not isinstance(ids, list) or len(set(ids)) < 2 or not all(isinstance(i, str) for i in ids):
                raise OverlayError("A bundle needs at least two different nodes")
            op.update(ids=list(dict.fromkeys(ids)), id=_s(raw, "id"), label=_s(raw, "label"))
        elif k == "remove_group":
            op.update(id=_s(raw, "id"))
        elif k == "mark_path":
            ids = raw.get("ids")
            if not isinstance(ids, list) or not ids or not all(isinstance(i, str) for i in ids) or raw.get("as") not in ("edge", "main"):
                raise OverlayError("Marking a path needs node ids and 'as': 'edge' or 'main'")
            op.update(ids=ids, **{"as": raw["as"]})
        out.append(op)
    return out


def scope(ops: list[dict]) -> list[str]:
    return sorted({o["diagram"] for o in ops})


# ---------------------------------------------------------------- applying
class _D:
    """Mutable working copy of a diagram."""
    def __init__(self, d: dict, track: bool):
        self.d = copy.deepcopy(d)
        self.track = track
        self.nodes = {n["id"]: n for n in self.d["nodes"]}
        self.edges = {e["id"]: e for e in self.d["edges"]}
        self.skipped: list[dict] = []
        self.cur = -1     # index (in the full operation list) of the operation being applied

    def status(self, item: dict, st: str):
        if self.track and item.get("planStatus") != "added":
            item["planStatus"] = st

    def drop_node(self, nid: str):
        self.nodes.pop(nid, None)
        for eid in [e for e, x in self.edges.items() if nid in (x["source"], x["target"])]:
            del self.edges[eid]
        for g in self.d.get("groups", []):
            if nid in g["members"]:
                g["members"] = [m for m in g["members"] if m != nid]

    def put_edge(self, source: str, target: str, kind: str, label: str, st: str = "added") -> Optional[dict]:
        if source == target:
            return None
        eid = f"{source}->{target}:{kind}"
        n = 2
        while eid in self.edges:
            ex = self.edges[eid]
            if (ex["source"], ex["target"], ex["kind"], ex["label"]) == (source, target, kind, label):
                return ex      # identical edge already there: merge into it
            eid = f"{source}->{target}:{kind}#{n}"
            n += 1
        e = {"id": eid, "source": source, "target": target, "kind": kind, "label": label}
        self.status(e, st)
        self.edges[eid] = e
        return e

    def finish(self) -> dict:
        live = set(self.nodes)
        self.d["nodes"] = list(self.nodes.values())
        self.d["edges"] = sorted((e for e in self.edges.values() if e["source"] in live and e["target"] in live), key=lambda e: e["id"])
        self.d["groups"] = [g for g in self.d.get("groups", []) if g["members"]]
        if self.skipped:
            self.d.setdefault("overlay", {})["skipped"] = self.skipped
        return self.d


def _skip(w: _D, op: dict, why: str):
    w.skipped.append({"op": op["op"], "id": op.get("id") or op.get("ids"), "why": why, "n": w.cur})


def _apply_one(w: _D, op: dict) -> None:
    k = op["op"]
    if k == "add_node":
        if op["id"] in w.nodes:
            return _skip(w, op, "id already exists")
        n = {"id": op["id"], "type": "custom", "shape": "rect", "label": op["label"], "custom": True, "meta": {}}
        if op.get("description"):
            n["description"] = op["description"]
        w.status(n, "added")
        w.nodes[n["id"]] = n
    elif k == "remove_node":
        if op["id"] not in w.nodes:
            return _skip(w, op, "node not in this diagram")
        w.drop_node(op["id"])
    elif k == "edit_node":
        n = w.nodes.get(op["id"])
        if not n:
            return _skip(w, op, "node not in this diagram")
        if op.get("label"):
            n["label"] = op["label"]
        if op.get("description") is not None:
            n["description"] = op["description"]
        if "tags" in op and n["type"] == "component":
            n["tags"] = op["tags"]
        n["edited"] = True
        w.status(n, "changed")
    elif k == "add_link":
        if op["source"] not in w.nodes or op["target"] not in w.nodes:
            return _skip(w, op, "an endpoint is not in this diagram")
        if op["source"] == op["target"]:
            return _skip(w, op, "a link needs two different nodes")
        w.put_edge(op["source"], op["target"], op["kind"], op["label"])
    elif k == "remove_link":
        if w.edges.pop(op["id"], None) is None:
            _skip(w, op, "link not in this diagram")
    elif k == "edit_link":
        e = w.edges.get(op["id"])
        if not e:
            return _skip(w, op, "link not in this diagram")
        if op.get("label") is not None:
            e["label"] = op["label"]
        if op.get("kind"):
            e["kind"] = op["kind"]
        w.status(e, "changed")
    elif k == "merge_nodes":
        ids = [i for i in op["ids"] if i in w.nodes]
        if len(ids) < 2:
            return _skip(w, op, "fewer than two of the nodes are in this diagram")
        if op["id"] in w.nodes:
            return _skip(w, op, "id already exists")
        members, touching = [], []
        for i in ids:
            n = w.nodes[i]
            members += n.get("members") or [{"id": i, "label": n["label"]}]
        for e in list(w.edges.values()):
            if e["source"] in ids or e["target"] in ids:
                touching.append(e)
        host_group = next((g for g in w.d.get("groups", []) if any(i in g["members"] for i in ids)), None)
        for i in ids:
            w.drop_node(i)
        node = {"id": op["id"], "type": "custom", "shape": "rect", "label": op["label"], "custom": True, "merged": True,
                "members": members, "meta": {}}
        w.status(node, "added")
        w.nodes[node["id"]] = node
        if host_group is not None:
            host_group["members"].append(node["id"])
        for e in touching:   # union of the edges, re-pointed at the merged node; links between the members disappear
            a = node["id"] if e["source"] in ids else e["source"]
            b = node["id"] if e["target"] in ids else e["target"]
            ne = w.put_edge(a, b, e["kind"], e["label"], "changed")
            if ne is not None:
                w.status(ne, "changed")
    elif k == "split_node":
        orig = w.nodes.get(op["id"])
        if not orig:
            return _skip(w, op, "node not in this diagram")
        a, b = op["parts"]
        if a["id"] == b["id"] or a["id"] in w.nodes or b["id"] in w.nodes:
            return _skip(w, op, "part ids must be new and different")
        touching = [e for e in w.edges.values() if op["id"] in (e["source"], e["target"])]
        hosts = [g for g in w.d.get("groups", []) if op["id"] in g["members"]]
        members = orig.get("members") or []
        owner_of = {e: 0 for e in (x for x in a["edges"])}
        owner_of.update({e: 1 for e in b["edges"] if e not in owner_of})
        m_owner = {m: 0 for m in a["members"]}
        m_owner.update({m: 1 for m in b["members"] if m not in m_owner})
        w.drop_node(op["id"])
        made = []
        for idx, p in enumerate((a, b)):
            n = {"id": p["id"], "type": "custom", "shape": "rect", "label": p["label"], "custom": True, "splitFrom": op["id"],
                 "splitFromLabel": orig["label"], "meta": {}}
            mem = [m for m in members if m_owner.get(m["id"], 0) == idx]
            if mem:
                n["members"] = mem
            w.status(n, "added")
            w.nodes[n["id"]] = n
            made.append(n["id"])
            for g in hosts:
                g["members"].append(n["id"])
        for e in touching:   # unassigned edges stay with the first part
            idx = owner_of.get(e["id"], 0)
            s = made[idx] if e["source"] == op["id"] else e["source"]
            t = made[idx] if e["target"] == op["id"] else e["target"]
            ne = w.put_edge(s, t, e["kind"], e["label"], "changed")
            if ne is not None:
                w.status(ne, "changed")
    elif k == "resolve_call":
        n, e = w.nodes.get(op["id"]), w.edges.get(op["id"])
        if n is not None:
            if op.get("target"):
                n["resolvedTo"], n["drill"] = op["target"], f"flow:{op['target']}"
            if op.get("label"):
                n["label"] = op["label"]
            n["unresolved"], n["status"] = False, "resolved"
            w.status(n, "changed")
        elif e is not None:
            e["kind"] = "call"
            w.status(e, "changed")
        else:
            _skip(w, op, "call not in this diagram")
    elif k == "add_group":     # a bundle made by the user: collapsed by default, one bundle per node
        members = [i for i in op["ids"] if i in w.nodes]
        if len(members) < 2:
            return _skip(w, op, "fewer than two of the nodes are in this diagram")
        if any(g["id"] == op["id"] for g in w.d.get("groups", [])):
            return _skip(w, op, "id already exists")
        for g in w.d.get("groups", []):
            g["members"] = [m for m in g["members"] if m not in members]
        w.d["groups"] = [g for g in w.d.get("groups", []) if len(g["members"]) >= 2]   # a bundle left with one node dissolves
        w.d.setdefault("groups", []).append({"id": op["id"], "label": f'{op["label"]} ({len(members)})', "members": sorted(members), "collapsed": True, "custom": True})
    elif k == "remove_group":
        before = len(w.d.get("groups", []))
        w.d["groups"] = [g for g in w.d.get("groups", []) if g["id"] != op["id"]]
        if len(w.d["groups"]) == before:
            _skip(w, op, "bundle not in this diagram")
    elif k == "mark_path":
        hit = False
        for i in op["ids"]:
            n = w.nodes.get(i)
            if not n:
                continue
            hit = True
            if op["as"] == "edge":
                n["edgeCase"], n["edgeReason"] = True, "marked as edge case"
            else:
                n["edgeCase"] = False
                n.pop("edgeReason", None)
            w.status(n, "changed")
        if not hit:
            _skip(w, op, "none of the nodes are in this diagram")


def apply_ops(d: dict, ops: list[dict], track: bool = False) -> dict:
    """Apply, in order, the operations that belong to this diagram. Returns a new diagram; `d` is untouched."""
    if not any(o["diagram"] == d["id"] for o in ops):
        return d
    w = _D(d, track)
    for i, op in enumerate(ops):
        if op["diagram"] == d["id"]:
            w.cur = i
            _apply_one(w, op)
    return w.finish()


# ---------------------------------------------------------------- diff view
def _sig_node(n: dict):
    return (n["label"], tuple(n.get("tags") or ()), n.get("description"), bool(n.get("edgeCase")), bool(n.get("unresolved")),
            n.get("resolvedTo"), tuple(m["id"] for m in n.get("members") or ()))


def _sig_edge(e: dict):
    return (e["source"], e["target"], e["kind"], e["label"])


def diff_view(cur: dict, new: dict) -> dict:
    """The plan's diagram plus whatever it removes, every element tagged `diff` = added | removed | changed."""
    out = copy.deepcopy(new)
    cn, nn = {n["id"]: n for n in cur["nodes"]}, {n["id"]: n for n in out["nodes"]}
    ce, ne = {e["id"]: e for e in cur["edges"]}, {e["id"]: e for e in out["edges"]}
    summary = {"nodesAdded": 0, "nodesRemoved": 0, "nodesChanged": 0, "linksAdded": 0, "linksRemoved": 0, "linksChanged": 0}
    for nid, n in nn.items():
        n.pop("planStatus", None)
        if nid not in cn:
            n["diff"] = "added"; summary["nodesAdded"] += 1
        elif _sig_node(cn[nid]) != _sig_node(n):
            n["diff"] = "changed"; summary["nodesChanged"] += 1
    for nid, n in cn.items():
        if nid not in nn:
            g = copy.deepcopy(n); g["diff"] = "removed"; summary["nodesRemoved"] += 1
            out["nodes"].append(g)
            nn[nid] = g
    for grp_cur in cur.get("groups", []):   # put removed nodes back into the group they were in, if that group survives
        for grp in out.get("groups", []):
            if grp["id"] == grp_cur["id"]:
                for m in grp_cur["members"]:
                    if m in nn and nn[m].get("diff") == "removed" and m not in grp["members"]:
                        grp["members"].append(m)
    for eid, e in ne.items():
        e.pop("planStatus", None)
        if eid not in ce:
            e["diff"] = "added"; summary["linksAdded"] += 1
        elif _sig_edge(ce[eid]) != _sig_edge(e):
            e["diff"] = "changed"; summary["linksChanged"] += 1
    edges = list(out["edges"])
    for eid, e in ce.items():
        if eid not in ne:
            g = dict(e); g["diff"] = "removed"; summary["linksRemoved"] += 1
            edges.append(g)
    out["edges"] = sorted(edges, key=lambda e: e["id"])
    out.setdefault("overlay", {})["diff"] = summary
    return out


def node_classes(n: dict) -> list[str]:
    """CSS classes for the SVG node, from plan/diff markers (the canvas prefixes them with 'ar-')."""
    out = []
    if n.get("planStatus"):
        out.append(f"plan-{n['planStatus']}")
    if n.get("diff"):
        out.append(f"diff-{n['diff']}")
    if n.get("custom"):
        out.append("custom")
    return out


# ---------------------------------------------------------------- the effective diagram for a view
def effective(base: dict, amendments: list[dict], view: str = "current", plans: Optional[dict] = None,
              draft: Optional[dict] = None) -> dict:
    """generated diagram + amendments (+ an amendment draft)  ->  'current'
       current + a plan's operations (stored, or the unsaved draft of that plan)  ->  'plan:<id>'
       current compared with that plan, removed elements kept and tagged            ->  'diff:<id>'
    `draft` = {"mode": "amendment" | "plan", "planId": str | None, "ops": [validated ops]} is the session's unsaved edits."""
    plans = plans or {}
    amend_ops = [o for a in amendments for o in a["ops"]]
    if draft and draft["mode"] == "amendment":
        amend_ops = amend_ops + draft["ops"]
    cur = apply_ops(base, amend_ops)
    kind, _, pid = view.partition(":")
    if kind not in ("plan", "diff") or not pid:
        return cur
    if draft and draft["mode"] == "plan" and draft.get("planId") == pid:
        plan_ops = draft["ops"]
    elif pid in plans:
        plan_ops = plans[pid]["ops"]
    else:
        raise KeyError(pid)
    new = apply_ops(cur, plan_ops, track=(kind == "plan"))
    return diff_view(cur, new) if kind == "diff" else new
