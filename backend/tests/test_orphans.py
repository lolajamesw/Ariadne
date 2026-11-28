import sys, pathlib, tempfile
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from test_levels import small_app, build
from helpers import make_model
from app import analyzer, annotations as A, ids, orphans as OR, overlays as O, resolver


def small_app_v2():
    """The repo after an update: tests are gone, UserRepo was removed (renamed elsewhere) and User moved."""
    return make_model({
        "api/__init__.py": {},
        "api/routes.py": {"imports": [("services.users", ["UserService"], 0)], "functions": ["create_user"]},
        "services/__init__.py": {},
        "services/users.py": {"imports": [("db.models", ["User"], 0)], "classes": [("UserService", [], [("repo", "UserRepo")], ["create", "get"])]},
        "db/__init__.py": {},
        "db/models.py": {"classes": [("Base", [], [], []), ("Account", ["Base"], [("id", "int")], [])]},
    }, other_files=["Dockerfile", "README.md", "infra/main.tf"])


def op(name, **kw):
    return O.validate_ops([{"op": name, "diagram": "L0", **kw}])[0]


def saved_work():
    comments = {"threads": {}}
    A.new_thread(comments, {"type": "node", "id": "class:services/users.py::UserRepo"}, "split this class")
    A.new_thread(comments, {"type": "node", "id": "class:services/users.py::UserService"}, "fine")
    A.new_thread(comments, {"type": "diagram", "id": "uml:comp:db"}, "db diagram")
    A.new_thread(comments, {"type": "link", "id": "comp:@tests->comp:services:aggregate"}, "tests coupling")
    notes = {"notes": {}, "tags": {}}
    A.set_note(notes, "class:db/models.py::User", "the user table")
    A.set_note(notes, "comp:api", "entry point")
    A.set_tags(notes, "file:services/users.py", ["legacy"])
    A.set_tags(notes, "class:db/models.py::User", ["core"])
    amend = [{"id": "a1", "name": "Fixes", "ops": [op("edit_node", id="comp:db", label="Database"), op("edit_link", id="comp:@tests->comp:services:aggregate", label="x")]}]
    plans = [{"id": "p1", "name": "Plan", "ops": [op("add_link", source="comp:api", target="comp:db"), op("edit_node", id="comp:@tests", label="T")]}]
    return comments, notes, amend, plans


def test_nothing_is_orphaned_before_the_update():
    m = small_app(); v = build(m)
    c, n, a, p = saved_work()
    r = OR.find(m, v, c, n, a, p)
    assert r["count"] == 0, r


def test_orphans_after_an_update_and_the_rest_persists():
    m = small_app_v2(); v = build(m)
    c, n, a, p = saved_work()
    r = OR.find(m, v, c, n, a, p)
    assert {t["target"]["id"] for t in r["comments"]} == {"class:services/users.py::UserRepo", "comp:@tests->comp:services:aggregate"}
    assert {x["id"] for x in r["notes"]} == {"class:db/models.py::User"}
    assert {x["id"] for x in r["tags"]} == {"class:db/models.py::User"}
    ops = {(o["kind"], o["ownerId"], o["index"]) for o in r["ops"]}
    assert ops == {("amendment", "a1", 1), ("plan", "p1", 1)}            # the two operations that touch the vanished tests component
    # everything that still resolves is untouched and keeps applying
    d = O.effective(v.diagrams["L0"], a)
    assert next(x for x in d["nodes"] if x["id"] == "comp:db")["label"] == "Database"


def test_overlay_created_ids_are_not_orphans_and_missing_diagrams_are():
    m = small_app_v2(); v = build(m)
    c = {"threads": {}}
    A.new_thread(c, {"type": "node", "id": "new:abc123"}, "on a node an overlay created")
    amend = [{"id": "a1", "name": "x", "ops": [O.validate_ops([{"op": "add_node", "diagram": "fm:comp:gone", "id": "new:z", "label": "Z"}])[0]]}]
    r = OR.find(m, v, c, {"notes": {}, "tags": {}}, amend, [])
    assert r["comments"] == [] and len(r["ops"]) == 1 and r["ops"][0]["why"] == "diagram no longer exists"


def test_remove_ops_by_position():
    items = [{"id": "a1", "ops": [1, 2, 3]}, {"id": "a2", "ops": [9]}]
    OR.remove_ops(items, "a1", {0, 2})
    assert items[0]["ops"] == [2] and items[1]["ops"] == [9]


def test_incremental_analysis_reuses_unchanged_files():
    tmp = pathlib.Path(tempfile.mkdtemp())
    (tmp / "a.py").write_text("x = 1\n"); (tmp / "b.py").write_text("y = 2\n")
    parsed = []

    def fake_parse(rel, src):
        parsed.append(rel)
        fid, cid, f_id = ids.file_id(rel), ids.class_id(rel, "C"), ids.func_id(rel, "f")
        return {"file": {"id": fid, "path": rel, "kind": "python", "lines": 1, "imports": [], "classes": [cid], "functions": [f_id], "parseError": False},
                "classes": {cid: {"id": cid, "file": fid, "name": "C", "qualname": "C", "bases": [], "attrs": [], "methods": []}},
                "functions": {f_id: {"id": f_id, "file": fid, "name": "f", "qualname": "f", "class": None, "calls": [{"chain": ["g"], "line": 1, "hidden": False}]}}}

    class SR:
        py_files = ["a.py", "b.py"]; other_files = []
    real = analyzer.parse_python_file
    analyzer.parse_python_file = fake_parse
    try:
        st1, st2 = {}, {}
        first = analyzer.analyze(tmp, SR, previous=None, stats=st1)
        assert st1 == {"reused": 0, "parsed": 2} and parsed == ["a.py", "b.py"]
        for f in first["functions"].values():                    # what resolution would have written
            f["calls"][0].update(status="resolved", resolved="func:zzz", candidates=["q"])
        (tmp / "b.py").write_text("y = 3\n")                      # only b.py changes
        parsed.clear()
        second = analyzer.analyze(tmp, SR, previous=first, stats=st2)
    finally:
        analyzer.parse_python_file = real
    assert st2 == {"reused": 1, "parsed": 1} and parsed == ["b.py"]
    reused = second["functions"][ids.func_id("a.py", "f")]["calls"][0]
    assert "status" not in reused and "resolved" not in reused and "candidates" not in reused and reused["chain"] == ["g"]
    assert second["files"]["file:a.py"]["sha"] != second["files"]["file:b.py"]["sha"] and first["files"]["file:b.py"]["sha"] != second["files"]["file:b.py"]["sha"]
    first["functions"][ids.func_id("a.py", "f")]["calls"][0]["status"] = "kept"   # deep copies: the previous model is not aliased
    assert "status" not in second["functions"][ids.func_id("a.py", "f")]["calls"][0]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn(); print("PASS", name)
