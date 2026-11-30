import sys, pathlib, copy
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from test_levels import small_app, build
from app import overlays as O, mermaid


def l0():
    m = small_app(); v = build(m)
    return v.diagrams["L0"]


def op(_name, **kw):
    return O.validate_ops([{"op": _name, "diagram": "L0", **kw}])[0]


def ids(d): return {n["id"] for n in d["nodes"]}
def edges(d): return {(e["source"], e["target"]) for e in d["edges"]}


def test_base_diagram_is_never_modified():
    d = l0(); snap = copy.deepcopy(d)
    O.apply_ops(d, [op("remove_node", id="comp:db"), op("add_node", id="new:1", label="Cache")])
    assert d == snap


def test_add_remove_edit_node():
    d = l0()
    r = O.apply_ops(d, [op("add_node", id="new:1", label="Cache", description="redis"), op("edit_node", id="comp:api", label="Public API", tags=["gateway"]),
                        op("remove_node", id="comp:db")])
    assert "new:1" in ids(r) and "comp:db" not in ids(r)
    api = next(n for n in r["nodes"] if n["id"] == "comp:api")
    assert api["label"] == "Public API" and api["tags"] == ["gateway"] and api["edited"]
    assert not any("comp:db" in (s, t) for s, t in edges(r))          # edges to the removed node go with it
    assert next(n for n in r["nodes"] if n["id"] == "new:1")["custom"] is True


def test_links():
    d = l0()
    r = O.apply_ops(d, [op("add_node", id="new:1", label="Cache"), op("add_link", source="comp:api", target="new:1", kind="manual_dashed", label="reads"),
                        op("remove_link", id="comp:api->comp:services:aggregate")])
    assert ("comp:api", "new:1") in edges(r) and ("comp:api", "comp:services") not in edges(r)
    eid = next(e["id"] for e in r["edges"] if e["target"] == "new:1")
    r2 = O.apply_ops(r, [op("edit_link", id=eid, label="writes", kind="manual")])
    e = next(e for e in r2["edges"] if e["id"] == eid)
    assert e["label"] == "writes" and e["kind"] == "manual"


def test_merge_unions_edges_and_lists_members():
    d = l0()
    r = O.apply_ops(d, [op("merge_nodes", ids=["comp:api", "comp:services"], id="new:m", label="Core")])
    assert "comp:api" not in ids(r) and "comp:services" not in ids(r)
    m = next(n for n in r["nodes"] if n["id"] == "new:m")
    assert [x["label"] for x in m["members"]] == [next(n for n in d["nodes"] if n["id"] == i)["label"] for i in ("comp:api", "comp:services")]
    assert ("new:m", "comp:db") in edges(r) and ("comp:@tests", "new:m") in edges(r)
    assert not any(s == t for s, t in edges(r))                        # the link between the members vanished
    assert "Core" in mermaid.to_mermaid(r) and "<small>" in mermaid.to_mermaid(r)


def test_split_assigns_edges_and_links_back():
    d = l0()
    out_edge = next(e["id"] for e in d["edges"] if e["source"] == "comp:services" and e["target"] == "comp:db")
    r = O.apply_ops(d, [op("split_node", id="comp:services", parts=[
        {"id": "new:a", "label": "Services A", "edges": [], "members": []},
        {"id": "new:b", "label": "Services B", "edges": [out_edge], "members": []}])])
    assert "comp:services" not in ids(r)
    assert ("new:b", "comp:db") in edges(r) and ("new:a", "comp:db") not in edges(r)
    assert ("comp:api", "new:a") in edges(r)                            # unassigned edges stay with the first part
    assert all(n.get("splitFrom") == "comp:services" for n in r["nodes"] if n["id"] in ("new:a", "new:b"))


def test_split_requires_two_parts_and_unknown_ops_rejected():
    for bad in ({"op": "split_node", "diagram": "L0", "id": "x", "parts": [{"id": "a", "label": "A"}]},
                {"op": "nope", "diagram": "L0"}, {"op": "add_link", "diagram": "L0", "source": "a", "target": "b", "kind": "weird"},
                {"op": "merge_nodes", "diagram": "L0", "ids": ["a"], "id": "m", "label": "M"}, {"op": "add_node", "diagram": "L0", "id": "n"}):
        try: O.validate_ops([bad]); assert False, bad
        except O.OverlayError: pass


def test_resolve_and_mark():
    d = {"id": "flow:x", "kind": "flowchart", "nodes": [
        {"id": "s1", "type": "step", "label": "call x()", "unresolved": True, "status": "dynamic"},
        {"id": "s2", "type": "step", "label": "ok", "meta": {}}], "edges": [
        {"id": "s1->s2:", "source": "s1", "target": "s2", "kind": "flow", "label": ""}], "groups": []}
    ops = O.validate_ops([{"op": "resolve_call", "diagram": "flow:x", "id": "s1", "target": "func:a.py::f", "label": "f()"},
                          {"op": "mark_path", "diagram": "flow:x", "ids": ["s1", "s2"], "as": "edge"}])
    r = O.apply_ops(d, ops)
    s1 = next(n for n in r["nodes"] if n["id"] == "s1")
    assert not s1["unresolved"] and s1["resolvedTo"] == "func:a.py::f" and s1["drill"] == "flow:func:a.py::f" and s1["edgeCase"]
    r2 = O.apply_ops(r, O.validate_ops([{"op": "mark_path", "diagram": "flow:x", "ids": ["s2"], "as": "main"}]))
    assert not next(n for n in r2["nodes"] if n["id"] == "s2")["edgeCase"]
    # unresolved call-graph edge: confirm it
    cg = {"id": "calls:f", "kind": "callgraph", "nodes": [{"id": "a", "type": "function", "label": "a"}, {"id": "b", "type": "function", "label": "b"}],
          "edges": [{"id": "a->b:call", "source": "a", "target": "b", "kind": "call_unresolved", "label": ""}], "groups": []}
    r3 = O.apply_ops(cg, O.validate_ops([{"op": "resolve_call", "diagram": "calls:f", "id": "a->b:call"}]))
    assert r3["edges"][0]["kind"] == "call"


def test_user_bundles():
    d = l0()
    r = O.apply_ops(d, [op("add_group", ids=["comp:api", "comp:db"], id="grp:user:1", label="Edge tiers")])
    g = next(x for x in r["groups"] if x["id"] == "grp:user:1")
    assert g["label"] == "Edge tiers (2)" and g["collapsed"] and sorted(g["members"]) == ["comp:api", "comp:db"]
    r2 = O.apply_ops(r, [op("add_group", ids=["comp:db", "comp:services"], id="grp:user:2", label="Other")])
    assert [x["id"] for x in r2["groups"]] == ["grp:user:2"]          # a node belongs to one bundle; the emptied one disappears
    r3 = O.apply_ops(r, [op("remove_group", id="grp:user:1")])
    assert not r3["groups"]
    try: O.validate_ops([{"op": "add_group", "diagram": "L0", "ids": ["a"], "id": "g", "label": "G"}]); assert False
    except O.OverlayError: pass


def test_stale_ops_are_skipped_not_fatal():
    d = l0()
    r = O.apply_ops(d, [op("remove_node", id="comp:gone"), op("add_link", source="comp:api", target="comp:gone"), op("edit_node", id="comp:db", label="DB")])
    sk = r["overlay"]["skipped"]
    assert {s["op"] for s in sk} == {"remove_node", "add_link"}
    assert next(n for n in r["nodes"] if n["id"] == "comp:db")["label"] == "DB"


def test_ops_only_apply_to_their_diagram():
    d = l0()
    other = [{"op": "remove_node", "diagram": "fm:comp:api", "id": "comp:db"}]
    assert O.apply_ops(d, other) is d


def test_effective_views_and_diff():
    d = l0()
    amend = [{"id": "a1", "ops": [op("edit_node", id="comp:db", label="Database")]}]
    plan_ops = [op("remove_node", id="comp:@tests"), op("add_node", id="new:q", label="Queue"), op("add_link", source="comp:api", target="new:q"),
                op("edit_node", id="comp:api", label="API v2")]
    plans = {"p1": {"id": "p1", "ops": plan_ops}}
    cur = O.effective(d, amend)
    assert next(n for n in cur["nodes"] if n["id"] == "comp:db")["label"] == "Database"               # amendments always show
    pl = O.effective(d, amend, "plan:p1", plans)
    assert "new:q" in ids(pl) and next(n for n in pl["nodes"] if n["id"] == "new:q")["planStatus"] == "added"
    assert next(n for n in pl["nodes"] if n["id"] == "comp:api")["planStatus"] == "changed"
    assert "new:q" not in ids(cur)                                                                    # plans only when selected
    df = O.effective(d, amend, "diff:p1", plans)
    st = {n["id"]: n.get("diff") for n in df["nodes"]}
    assert st["new:q"] == "added" and st["comp:@tests"] == "removed" and st["comp:api"] == "changed" and st["comp:db"] is None
    assert any(e.get("diff") == "removed" for e in df["edges"]) and any(e.get("diff") == "added" for e in df["edges"])
    assert df["overlay"]["diff"]["nodesAdded"] == 1 and df["overlay"]["diff"]["nodesRemoved"] == 1
    try: O.effective(d, amend, "plan:nope", plans); assert False
    except KeyError: pass


def test_drafts_preview_before_saving():
    d = l0()
    draft_a = {"mode": "amendment", "planId": None, "ops": [op("remove_node", id="comp:db")]}
    assert "comp:db" not in ids(O.effective(d, [], "current", {}, draft_a))
    assert "comp:db" in ids(O.effective(d, [], "current", {}))
    draft_p = {"mode": "plan", "planId": "p1", "ops": [op("add_node", id="new:z", label="Z")]}
    plans = {"p1": {"id": "p1", "ops": []}}
    assert "new:z" in ids(O.effective(d, [], "plan:p1", plans, draft_p))
    assert "new:z" not in ids(O.effective(d, [], "current", plans, draft_p))      # toggling to Current hides plan edits


def test_mermaid_export_is_clean_and_deterministic_styling_is_render_only():
    d = l0()
    plans = {"p1": {"id": "p1", "ops": [op("add_node", id="new:q", label="Queue"), op("add_link", source="comp:api", target="new:q")]}}
    pl = O.effective(d, [], "plan:p1", plans)
    plain, styled = mermaid.to_mermaid(pl), mermaid.to_mermaid(pl, styled=True)
    assert "linkStyle" not in plain and "linkStyle" in styled and styled.startswith(plain)
    assert mermaid.to_mermaid(pl) == mermaid.to_mermaid(O.effective(d, [], "plan:p1", plans))
    dashed = O.apply_ops(d, [op("add_node", id="new:q", label="Q"), op("add_link", source="comp:api", target="new:q", kind="manual_dashed")])
    assert "-.->" in mermaid.to_mermaid(dashed)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn(); print("PASS", name)
