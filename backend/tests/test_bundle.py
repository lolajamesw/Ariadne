import sys, pathlib, json
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from test_levels import small_app, build
from app import annotations as A, bundle as B, overlays as O


def op(name, **kw): return O.validate_ops([{"op": name, "diagram": "L0", **kw}])[0]


def state():
    comments = {"threads": {}}
    t = A.new_thread(comments, {"type": "node", "id": "comp:api"}, "hello"); A.reply(comments, t["id"], "world"); A.set_status(comments, t["id"], "resolved")
    pt = A.new_thread(comments, {"type": "node", "id": "comp:db"}, "inside the plan", plan="p1")
    notes = {"notes": {}, "tags": {}}; A.set_note(notes, "comp:api", "n"); A.set_tags(notes, "comp:db", ["x"])
    amend = [{"id": "a1", "name": "Fix", "createdAt": "t", "ops": [op("edit_node", id="comp:db", label="DB")]}]
    plans = [{"id": "p1", "name": "Plan", "description": "d", "createdAt": "t", "updatedAt": "t", "ops": [op("add_node", id="new:q", label="Q")]}]
    return amend, plans, comments, notes, pt


def test_round_trip_into_an_empty_repo():
    amend, plans, comments, notes, _ = state()
    bundle = json.loads(json.dumps(B.export_bundle({"owner": "o", "repo": "r", "commit": "abc"}, amend, plans, comments, notes)))
    a2, p2, c2, n2, rep = B.import_bundle(bundle, [], [], {"threads": {}}, {"notes": {}, "tags": {}})
    assert a2 == amend and p2 == plans and c2 == comments and n2 == notes
    assert rep["amendments"] == 1 and rep["plans"] == 1 and rep["threads"] == 2 and rep["skipped"] == []


def test_merge_never_alters_or_duplicates_existing_work():
    amend, plans, comments, notes, _ = state()
    bundle = B.export_bundle({"owner": "o", "repo": "r"}, amend, plans, comments, notes)
    a2, p2, c2, n2, rep = B.import_bundle(bundle, amend, plans, comments, notes)       # importing onto itself
    assert (a2, p2, c2, n2) == (amend, plans, comments, notes) and rep["amendments"] == rep["plans"] == rep["threads"] == 0
    other_plans = [{"id": "p1", "name": "Different", "description": "", "createdAt": "t", "updatedAt": "t", "ops": [op("add_node", id="new:z", label="Z")]}]
    _, p3, c3, _, rep = B.import_bundle(bundle, [], other_plans, {"threads": {}}, {"notes": {}, "tags": {}})
    assert len(p3) == 2 and p3[0]["name"] == "Different" and p3[1]["id"] != "p1" and rep["plans"] == 1
    scoped = [t for t in c3["threads"].values() if t["plan"]]
    assert scoped and scoped[0]["plan"] == p3[1]["id"]                                # plan-scoped comments follow the renamed plan


def test_replace_and_validation():
    amend, plans, comments, notes, _ = state()
    bundle = B.export_bundle({"owner": "o", "repo": "r"}, amend, [], {"threads": {}}, {"notes": {}, "tags": {}})
    a2, p2, c2, n2, rep = B.import_bundle(bundle, [], plans, comments, notes, replace=True)
    assert p2 == [] and c2["threads"] == {} and n2 == {"notes": {}, "tags": {}} and rep["mode"] == "replace"
    for bad in ({}, {"format": "nope"}, {"format": B.FORMAT, "version": 99}):
        try: B.import_bundle(bad, [], [], {"threads": {}}, {"notes": {}, "tags": {}}); assert False
        except B.BundleError: pass
    broken = dict(bundle, amendments=[{"id": "x", "name": "bad", "ops": [{"op": "nope", "diagram": "L0"}]}], comments=[{"id": "t", "target": {"type": "zzz", "id": "a"}, "comments": []}])
    _, _, _, _, rep = B.import_bundle(broken, [], [], {"threads": {}}, {"notes": {}, "tags": {}})
    assert len(rep["skipped"]) == 2 and rep["amendments"] == 0 and rep["threads"] == 0


def test_mermaid_document_is_deterministic_and_clean():
    m = small_app(); v = build(m)
    m["meta"].update(owner="o", repo="r", commit="abc")
    amend = [{"id": "a1", "ops": [op("edit_node", id="comp:db", label="Database")]}]
    plans = {"p1": {"id": "p1", "ops": [op("add_node", id="new:q", label="Queue")]}}
    d1, d2 = B.mermaid_document(m, v, amend, plans), B.mermaid_document(m, v, amend, plans)
    assert d1 == d2 and d1.count("```mermaid") == len(v.diagrams)
    assert "Database" in d1 and "Queue" not in d1 and "linkStyle" not in d1
    assert "Queue" in B.mermaid_document(m, v, amend, plans, "plan:p1") and "linkStyle" not in B.mermaid_document(m, v, amend, plans, "plan:p1")
    assert d1.index("## ") < d1.index("`L0`")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn(); print("PASS", name)
