import sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from test_levels import small_app, build
from app import annotations as A, search


def setup():
    m = small_app(); v = build(m)
    return m, v, {"threads": {}}


def test_thread_lifecycle():
    _, _, data = setup()
    t = A.new_thread(data, {"type": "node", "id": "file:api/routes.py"}, "  why is this here?  ")
    assert t["status"] == "open" and t["comments"][0]["text"] == "why is this here?" and "author" not in t["comments"][0]
    A.reply(data, t["id"], "legacy")
    assert len(t["comments"]) == 2
    A.set_status(data, t["id"], "resolved")
    assert t["status"] == "resolved" and "resolvedAt" in t
    A.set_status(data, t["id"], "open")
    assert t["status"] == "open" and "resolvedAt" not in t
    for bad in ("", "   ", None):
        try: A.reply(data, t["id"], bad); assert False
        except A.AnnotationError: pass
    try: A.new_thread(data, {"type": "banana", "id": "x"}, "hi"); assert False
    except A.AnnotationError: pass
    try: A.reply(data, "nope", "hi"); assert False
    except KeyError: pass


def test_plan_scoping():
    _, _, data = setup()
    g = A.new_thread(data, {"type": "node", "id": "comp:api"}, "global")
    p = A.new_thread(data, {"type": "node", "id": "comp:api"}, "only in plan 1", plan="plan1")
    assert {t["id"] for t in A.visible_threads(data, None)} == {g["id"]}
    assert {t["id"] for t in A.visible_threads(data, "plan1")} == {g["id"], p["id"]}
    assert {t["id"] for t in A.visible_threads(data, "plan2")} == {g["id"]}


def test_rollup_badges():
    m, v, data = setup()
    # a comment on a method rolls up method -> class -> file -> component
    fn = "func:services/users.py::UserService.create"
    A.new_thread(data, {"type": "node", "id": fn}, "edge case?")
    done = A.new_thread(data, {"type": "node", "id": "class:services/users.py::UserRepo"}, "old")
    A.set_status(data, done["id"], "resolved")
    c = A.compute_counts(A.visible_threads(data, None), v)
    assert c[fn]["ownOpen"] == 1
    assert c["class:services/users.py::UserService"]["subOpen"] == 1
    assert c["file:services/users.py"]["subOpen"] == 1 and c["file:services/users.py"]["subResolved"] == 1
    assert c["comp:services"]["subOpen"] == 1 and c["comp:services"]["ownOpen"] == 0
    assert "comp:api" not in c
    # resolving removes it from the open count but keeps the resolved count
    only = [t for t in data["threads"].values() if t["target"]["id"] == fn][0]
    A.set_status(data, only["id"], "resolved")
    c = A.compute_counts(A.visible_threads(data, None), v)
    assert c["comp:services"]["subOpen"] == 0 and c["comp:services"]["subResolved"] == 2


def test_step_link_and_diagram_rollup():
    m, v, data = setup()
    step = "func:api/routes.py::create_user#1.c0"
    A.new_thread(data, {"type": "node", "id": step}, "step note")
    A.new_thread(data, {"type": "link", "id": "comp:api->comp:services:aggregate"}, "coupling")
    A.new_thread(data, {"type": "diagram", "id": "uml:comp:db"}, "db map needs work")
    A.new_thread(data, {"type": "diagram", "id": "flow:func:api/routes.py::create_user"}, "flow-level")
    c = A.compute_counts(A.visible_threads(data, None), v)
    assert c[step]["ownOpen"] == 1
    assert c["func:api/routes.py::create_user"]["subOpen"] == 2     # step + diagram comment on its flowchart
    assert c["comp:services"]["subOpen"] == 1                      # link endpoint
    assert c["comp:db"]["subOpen"] == 1                            # diagram comment rolls up to its component
    assert c["comp:api"]["ownOpen"] == 0


def test_edge_ends():
    assert A.edge_ends("comp:a->comp:b:aggregate") == ["comp:a", "comp:b"]
    assert A.edge_ends("func:x.py::f#1->func:x.py::f#2:yes") == ["func:x.py::f#1", "func:x.py::f#2"]
    assert A.edge_ends("func:x.py::f#1->func:x.py::f#2:") == ["func:x.py::f#1", "func:x.py::f#2"]


def test_notes_and_tags():
    notes = {"notes": {}, "tags": {}}
    A.set_note(notes, "comp:api", "  Public entry point.  ")
    assert notes["notes"]["comp:api"]["text"] == "Public entry point."
    A.set_note(notes, "comp:api", "")
    assert "comp:api" not in notes["notes"]
    A.set_tags(notes, "comp:api", [" Deprecated ", "deprecated", "needs   refactor", "", "x" * 50])
    assert notes["tags"]["comp:api"] == ["Deprecated", "needs refactor", "x" * 30]
    A.set_tags(notes, "comp:api", [])
    assert "comp:api" not in notes["tags"]


def test_search_includes_annotations():
    m, v, data = setup()
    A.new_thread(data, {"type": "node", "id": "file:api/routes.py"}, "rate limiting is missing")
    A.new_thread(data, {"type": "link", "id": "file:api/routes.py->file:services/users.py:import"}, "tight coupling")
    notes = {"notes": {"comp:db": {"text": "owns migrations", "updatedAt": "x"}}, "tags": {"comp:db": ["deprecated"]}}
    ann = A.search_annotations(A.visible_threads(data, None), notes)
    def crumbs(vv, did):
        out, cur = [], did
        while cur:
            d = vv.diagrams[cur]; out.append({"id": cur, "label": d["crumb"]}); cur = d["parent"]
        return list(reversed(out))
    idx = {i["id"]: i for i in search.build_index(m, v, crumbs, ann)}
    r = idx["file:api/routes.py"]
    assert "rate limiting" in r["annot"] and "tight coupling" in r["annot"]   # link comment filed under its source
    assert r["openComments"] == 2
    assert idx["comp:db"]["userTags"] == ["deprecated"] and "migrations" in idx["comp:db"]["annot"]
    assert idx["comp:api"]["annot"] == "" and idx["comp:api"]["openComments"] == 0


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn(); print("PASS", name)
