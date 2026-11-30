"""Deterministic Mermaid emitter (spec section 6). Same IR in -> byte-identical text out:
sorted nodes/edges, ids derived from stable ids, no timestamps or random values."""
from __future__ import annotations
import re
from .ids import mermaid_id

MAX_UML_ATTRS = 10
MAX_UML_METHODS = 12
SHAPES = {"rect": ("[", "]"), "stadium": ("([", "])"), "diamond": ("{", "}"), "hexagon": ("{{", "}}"), "round": ("(", ")")}
DASHED_KINDS = {"flow_dashed", "call_unresolved", "manual_dashed"}
STATUS_STYLE = {   # render-only link styling for plan / diff views (never part of an export)
    "added": "stroke:#16a34a,stroke-width:2.5px,stroke-dasharray:6 4", "changed": "stroke:#d97706,stroke-width:2.5px",
    "removed": "stroke:#dc2626,stroke-width:2.5px,stroke-dasharray:2 4",
}


def _q(text: str) -> str:
    return str(text).replace('"', "#quot;").replace("\n", " ")


def _visible_map(d: dict, expanded: set[str]) -> dict[str, str]:
    """node id -> id of what represents it on screen (itself, or its collapsed group)."""
    rep = {n["id"]: n["id"] for n in d["nodes"]}
    for g in d.get("groups", []):
        if g["id"] not in expanded and g.get("collapsed", True):
            for m in g["members"]:
                rep[m] = g["id"]
    return rep


def _edges(d: dict, rep: dict[str, str]):
    """Edges re-pointed at collapsed groups; parallel edges merge, counts add up when numeric."""
    merged: dict[tuple, dict] = {}
    for e in d["edges"]:
        a, b = rep.get(e["source"], e["source"]), rep.get(e["target"], e["target"])
        if a == b:
            continue
        key = (a, b, e["kind"], "" if e["label"].isdigit() else e["label"])
        if key in merged:
            m = merged[key]
            if m["label"].isdigit() and e["label"].isdigit():
                m["label"] = str(int(m["label"]) + int(e["label"]))
            elif a != e["source"] or b != e["target"]:
                m["_n"] += 1
        else:
            merged[key] = {"source": a, "target": b, "kind": e["kind"], "label": e["label"], "_n": 1,
                           "status": e.get("diff") or e.get("planStatus")}
    for m in merged.values():
        if not m["label"] and m["_n"] > 1:
            m["label"] = str(m["_n"])
    return [merged[k] for k in sorted(merged)]


def to_mermaid(d: dict, expanded: set[str] | None = None, styled: bool = False) -> str:
    """`styled=True` appends linkStyle lines for plan/diff views (used for rendering only; exports leave it off)."""
    expanded = expanded or set()
    text = _uml(d, expanded) if d["kind"] == "uml" else _flowchart(d, expanded, layout=styled)
    if styled:
        rep = _visible_map(d, expanded)
        extra = [f"  linkStyle {i} {STATUS_STYLE[e['status']]}" for i, e in enumerate(_edges(d, rep)) if e.get("status") in STATUS_STYLE]
        text += "\n".join(extra) + ("\n" if extra else "")
    return text


def _node_line(n: dict) -> str:
    label = n["label"]
    if n["type"] == "component":
        extra = []
        if n.get("tags"):
            extra.append("/".join(n["tags"]))
        if not n.get("analyzed", True):
            extra.append("not analyzed")
        elif n.get("meta", {}).get("files"):
            extra.append(f"{n['meta']['files']} file{'' if n['meta']['files'] == 1 else 's'}")
        if extra:
            label = f'{label}<br/><small>{_q(" · ".join(extra))}</small>'
        return f'{mermaid_id(n["id"])}["{label if "<br/>" in label else _q(label)}"]'
    if n["type"] == "function":
        base = n["path"].rsplit("/", 1)[-1] if n.get("path") else ""
        return f'{mermaid_id(n["id"])}["{_q(label)}<br/><small>{_q(base)}</small>"]'
    shape = n.get("shape", "rect")
    open_, close = SHAPES.get(shape, SHAPES["rect"])
    if n.get("members"):   # a merged node lists the nodes it stands for
        names = [m["label"] for m in n["members"]]
        label = f'{_q(label)}<br/><small>{_q(" · ".join(names[:6]) + (" …" if len(names) > 6 else ""))}</small>'
        return f'{mermaid_id(n["id"])}{open_}"{label}"{close}'
    return f'{mermaid_id(n["id"])}{open_}"{_q(label)}"{close}'


ISOLATED_MIN = 4


def isolated_vertices(d: dict, expanded: set[str]) -> list[str]:
    """Visible vertices (nodes, collapsed bundles) with no edge at all. Mermaid's layouts rank nodes by their connections and put
    unconnected ones in one long row, so the canvas re-packs these into a grid after rendering. Not part of exported Mermaid."""
    if d["kind"] == "flowchart":
        return []
    rep = _visible_map(d, expanded)
    open_members = {m for g in d.get("groups", []) if g["id"] in expanded or not g.get("collapsed", True) for m in g["members"]}
    touched = {x for e in _edges(d, rep) for x in (e["source"], e["target"])}
    out = sorted(v for v in set(rep.values()) if v not in touched and v not in open_members)
    return out if len(out) >= ISOLATED_MIN else []


def _flowchart(d: dict, expanded: set[str], layout: bool = False) -> str:
    rep = _visible_map(d, expanded)
    direction = d.get("direction", "TD")
    lines = [f"flowchart {direction}"]
    in_group = set()
    node_by_id = {n["id"]: n for n in d["nodes"]}
    for g in sorted(d.get("groups", []), key=lambda g: g["id"]):
        if g["id"] in expanded or not g.get("collapsed", True):
            lines.append(f'  subgraph {mermaid_id(g["id"])}["{_q(g["label"])}"]')
            for m in sorted(g["members"]):
                lines.append("    " + _node_line(node_by_id[m]))
                in_group.add(m)
            lines.append("  end")
        else:
            lines.append(f'  {mermaid_id(g["id"])}[["{_q(g["label"])}"]]')
            in_group.update(g["members"])
    for n in sorted(d["nodes"], key=lambda n: n["id"]):
        if n["id"] not in in_group:
            lines.append("  " + _node_line(n))
    for e in _edges(d, rep):
        a, b = mermaid_id(e["source"]), mermaid_id(e["target"])
        arrow = "-.->" if e["kind"] in DASHED_KINDS else "-->"
        lines.append(f'  {a} {arrow}|{_q(e["label"])}| {b}' if e["label"] else f"  {a} {arrow} {b}")
    if layout:   # rendering only: the function a call graph is centred on stands out
        focus = [mermaid_id(n["id"]) for n in d["nodes"] if n.get("focus")]
        if focus:
            lines.append("  classDef focusNode font-size:18px,font-weight:700,stroke-width:3px")
            lines.append(f"  class {','.join(focus)} focusNode")
    return "\n".join(lines) + "\n"


def _class_block(n: dict, indent: str) -> list[str]:
    mid = mermaid_id(n["id"])
    out = [f'{indent}class {mid}["{_q(n["label"])}"] {{']
    attrs = n.get("attrs", [])
    for a in attrs[:MAX_UML_ATTRS]:
        out.append(f'{indent}  +{_q(a["name"])}{(": " + _q(a["type"])) if a.get("type") else ""}')
    if len(attrs) > MAX_UML_ATTRS:
        out.append(f"{indent}  +… {len(attrs) - MAX_UML_ATTRS} more attributes")
    methods = n.get("methods", [])
    for m in methods[:MAX_UML_METHODS]:
        out.append(f'{indent}  +{_q(m["name"])}()')
    if len(methods) > MAX_UML_METHODS:
        out.append(f"{indent}  +… {len(methods) - MAX_UML_METHODS} more methods")
    out.append(f"{indent}}}")
    return out


def uml_namespaces(d: dict) -> dict[str, str]:
    """group id -> the readable, unique namespace name used in classDiagram text (it is the only title Mermaid can show)."""
    used: set[str] = set()
    out: dict[str, str] = {}
    for g in sorted(d.get("groups", []), key=lambda g: g["id"]):
        name = re.sub(r"[^A-Za-z0-9]+", "_", re.sub(r"\s*\(\d+\)$", "", g["label"])).strip("_") or "group"
        if name[0].isdigit():
            name = "g_" + name
        n, k = name, 2
        while n in used:
            n, k = f"{name}_{k}", k + 1
        used.add(n)
        out[g["id"]] = n
    return out


def _uml(d: dict, expanded: set[str]) -> str:
    rep = _visible_map(d, expanded)
    ns = uml_namespaces(d)
    lines = ["classDiagram"]
    node_by_id = {n["id"]: n for n in d["nodes"]}
    in_group = set()
    for g in sorted(d.get("groups", []), key=lambda g: g["id"]):
        in_group.update(g["members"])
        if g["id"] in expanded or not g.get("collapsed", True):
            lines.append(f'  namespace {ns[g["id"]]} {{')
            for m in sorted(g["members"]):
                lines.extend(_class_block(node_by_id[m], "    "))
            lines.append("  }")
        else:
            gid = mermaid_id(g["id"])
            lines.append(f'  class {gid}["{_q(g["label"])}"]')
    for n in sorted(d["nodes"], key=lambda n: n["id"]):
        if n["id"] not in in_group:
            lines.extend(_class_block(n, "  "))
    for e in _edges(d, rep):
        a, b = mermaid_id(e["source"]), mermaid_id(e["target"])
        if e["kind"] == "inherit":
            lines.append(f"  {a} <|-- {b}")
        elif e["kind"] == "uses":
            lines.append(f"  {a} ..> {b}")
        else:
            lines.append(f"  {a} *-- {b}")
    return "\n".join(lines) + "\n"
