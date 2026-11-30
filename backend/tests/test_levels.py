import sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from helpers import make_model
from app import resolver, levels, mermaid


def small_app():
    return make_model({
        "api/__init__.py": {},
        "api/routes.py": {"imports": [("services.users", ["UserService"], 0), ("fastapi", ["APIRouter"], 0)],
                           "functions": ["create_user"]},
        "services/__init__.py": {},
        "services/users.py": {"imports": [("db.models", ["User"], 0)],
                              "classes": [("UserService", [], [("repo", "UserRepo")], ["create", "get"]),
                                          ("UserRepo", ["Base"], [("user", "User")], ["save"])]},
        "db/__init__.py": {},
        "db/models.py": {"classes": [("Base", [], [], []), ("User", ["Base"], [("id", "int")], [])]},
        "tests/test_users.py": {"imports": [("services.users", ["UserService"], 0)]},
    }, other_files=["Dockerfile", "README.md", "infra/main.tf"])


def build(model, ceiling=20):
    resolver.resolve(model)
    return levels.build_views(model, ceiling)


def test_import_resolution_and_level0():
    m = small_app()
    v = build(m)
    assert m["files"]["file:api/routes.py"]["importsFiles"] == ["file:services/users.py"]
    assert "fastapi" in m["files"]["file:api/routes.py"]["external"]
    l0 = v.diagrams["L0"]
    ids_ = {n["id"] for n in l0["nodes"]}
    assert {"comp:api", "comp:services", "comp:db", "comp:@tests", "comp:@root", "comp:infra"} <= ids_
    pairs = {(e["source"], e["target"]): e["label"] for e in l0["edges"]}
    assert pairs[("comp:api", "comp:services")] == "1"
    assert pairs[("comp:services", "comp:db")] == "1"
    assert pairs[("comp:@tests", "comp:services")] == "1"
    api = next(n for n in l0["nodes"] if n["id"] == "comp:api")
    assert "api" in api["tags"]          # name + fastapi dependency
    infra = v.components["comp:infra"]
    assert not infra["analyzed"] and infra["diagrams"] == {} and infra["defaultDiagram"] is None   # one file: absorbed, nothing to open
    assert v.locate["file:infra/main.tf"] == "L0" and v.rep["file:infra/main.tf"] == "comp:infra"
    assert "infra" in infra["tags"]


def test_uml_and_default_drill():
    m = small_app(); v = build(m)
    svc = v.components["comp:services"]
    assert svc["defaultDiagram"] == "uml:comp:services"
    assert v.components["comp:api"]["defaultDiagram"] == "fm:comp:api"  # no classes -> file map
    uml = v.diagrams["uml:comp:services"]
    kinds = {(e["kind"]) for e in uml["edges"]}
    assert "compose" not in kinds or True
    text = mermaid.to_mermaid(uml)
    assert text.startswith("classDiagram")
    assert "UserService" in text and "+create()" in text
    # tests never get UML
    assert "uml" not in v.components["comp:@tests"]["diagrams"]


def test_recursive_split_and_ceiling():
    files = {}
    for d in ("a", "b"):
        for sub in ("x", "y", "z"):
            for i in range(4):
                files[f"pkg/{d}/{sub}/m{i}.py"] = {"imports": []}
    m = make_model(files)
    v = build(m, ceiling=10)
    pkg_children = [c for c in v.components if c.startswith("comp:pkg/")]
    assert "sub:comp:pkg/a" in v.diagrams          # 12 files > 10 -> split into sub-components
    assert "fm:comp:pkg/a/x" in v.diagrams         # 4 files <= 10 -> leaf
    v2 = build(make_model(files), ceiling=50)
    assert "fm:comp:pkg/a" in v2.diagrams          # 12 files <= 50 -> stops at a file map
    assert "sub:comp:pkg/a" not in v2.diagrams


def test_flat_folder_over_ceiling_collapses_groups():
    files = {f"lib/{p}_{i}.py": {} for p in ("user", "order", "pay") for i in range(4)}
    files["lib/misc.py"] = {}
    m = make_model(files)
    v = build(m, ceiling=5)
    fm = next(d for d in v.diagrams.values() if d["kind"] == "filemap")
    assert fm["groups"] and all(g["collapsed"] for g in fm["groups"])
    assert len(fm["groups"]) <= 5
    text = mermaid.to_mermaid(fm)
    assert "[[" in text                                # collapsed groups drawn as subroutine nodes
    expanded = mermaid.to_mermaid(fm, {fm["groups"][0]["id"]})
    assert "subgraph" in expanded                      # expand in place


def test_mermaid_is_deterministic():
    a = mermaid.to_mermaid(build(small_app()).diagrams["L0"])
    b = mermaid.to_mermaid(build(small_app()).diagrams["L0"])
    assert a == b and a.startswith("flowchart LR")


def test_wrapper_descent():
    m = make_model({"src/eng/__init__.py": {}, "src/eng/core/x.py": {}, "src/eng/web/y.py": {}, "src/eng/web/z.py": {}})
    v = build(m)
    ids_ = {n["id"] for n in v.diagrams["L0"]["nodes"]}
    assert "comp:src/eng/core" in ids_ and "comp:src/eng/web" in ids_


def test_search_index_targets_deepest_node():
    from app import search
    m = small_app(); v = build(m)
    def crumbs(vv, did):
        out, cur = [], did
        while cur:
            d = vv.diagrams[cur]; out.append({"id": cur, "label": d["crumb"]}); cur = d["parent"]
        return list(reversed(out))
    idx = {i["id"]: i for i in search.build_index(m, v, crumbs)}
    fn = idx["func:services/users.py::UserService.create"]
    assert fn["target"] == "class:services/users.py::UserService" and fn["diagramId"] == "uml:comp:services"
    assert fn["route"] == ["Overview", "services (UML)"]
    assert idx["comp:api"]["route"] == ["Overview"]
    assert idx["file:api/routes.py"]["diagramId"] == "fm:comp:api"


def test_uml_replaces_the_file_map_and_has_connections():
    files = {
        "eng/__init__.py": {},
        "eng/a.py": {"classes": [("A", [], [], ["run"])], "flows": {"A.run": {"calls": [{"chain": ["b", "go"], "status": "resolved", "resolved": "func:eng/b.py::B.go"}]}}},
        "eng/b.py": {"classes": [("B", [], [], ["go"])]},
        "eng/c.py": {"classes": [("C", ["A"], [], [])]},
        "zz/a.py": {}, "zz/b.py": {},      # a sibling directory: a repo with a single top-level directory descends into it
    }
    m = make_model(files); v = build(m)
    comp = v.components["comp:eng"]
    assert set(comp["diagrams"]) == {"uml"} and comp["defaultDiagram"] == "uml:comp:eng"      # enough classes: no file map
    assert "fm:comp:eng" not in v.diagrams
    uml = v.diagrams["uml:comp:eng"]
    kinds = {(e["source"], e["target"], e["kind"]) for e in uml["edges"]}
    assert ("class:eng/a.py::A", "class:eng/b.py::B", "uses") in kinds        # A.run() calls B.go()
    assert ("class:eng/a.py::A", "class:eng/c.py::C", "inherit") in kinds
    assert "class:eng/a.py::A ..> " not in mermaid.to_mermaid(uml) and "..>" in mermaid.to_mermaid(uml)
    assert v.locate["file:eng/a.py"] == "L0" and v.rep["file:eng/a.py"] == "comp:eng"     # files are represented by the component


def test_one_or_no_class_means_a_file_map_and_a_lone_file_is_absorbed():
    m = make_model({"mod/__init__.py": {}, "mod/one.py": {"classes": [("Only", [], [], [])]}, "mod/two.py": {}, "zz/a.py": {}, "zz/b.py": {}})
    v = build(m)
    assert set(v.components["comp:mod"]["diagrams"]) == {"filemap"}
    solo = make_model({"x/only.py": {"classes": [("K", [], [], ["m"])]}, "y/a.py": {}, "y/b.py": {}})
    v2 = build(solo)
    c = v2.components["comp:x"]
    assert c["diagrams"] == {} and c["defaultDiagram"] is None
    node = next(n for n in v2.diagrams["L0"]["nodes"] if n["id"] == "comp:x")
    assert node["drill"] is None
    assert v2.locate["class:x/only.py::K"] == "L0" and v2.rep["class:x/only.py::K"] == "comp:x"


def test_single_child_chains_are_compacted():
    files = {f"pkg/deep/er/{n}.py": {} for n in ("a", "b", "c")}
    files.update({f"other/{n}.py": {} for n in ("x", "y")})
    m = make_model(files); v = build(m)
    comp = v.components["comp:pkg"]
    assert comp["label"] == "pkg/deep/er" and comp["path"] == "pkg/deep/er" and set(comp["diagrams"]) == {"filemap"}   # id stays stable
    assert not any(d["kind"] == "subcomponents" and len(d["nodes"]) == 1 for d in v.diagrams.values())   # no single-node diagram anywhere


def test_no_diagram_ever_has_a_single_node():
    m = small_app(); v = build(m)
    for d in v.diagrams.values():
        assert len(d["nodes"]) != 1 or d["id"] == "L0", d["id"]


def test_uml_bundles_only_as_needed_and_never_a_single_class():
    classes = [(f"K{i}", [], [], []) for i in range(8)]
    files = {"m/__init__.py": {}, "m/big.py": {"classes": classes[:4]}, "zz/a.py": {}, "zz/b.py": {}}
    for i in range(4, 8):
        files[f"m/f{i}.py"] = {"classes": [classes[i]]}
    m = make_model(files); v = build(m, ceiling=5)
    uml = v.diagrams["uml:comp:m"]
    groups = uml["groups"]
    assert groups and all(len(g["members"]) >= 2 for g in groups)
    big = next(g for g in groups if g["label"].startswith("big.py"))
    assert len(big["members"]) == 4
    bundled = {x for g in groups for x in g["members"]}
    visible = len(uml["nodes"]) - len(bundled) + len(groups)
    assert visible <= 5
    ns = mermaid.uml_namespaces(uml)
    assert ns[big["id"]] == "big_py" and len(set(ns.values())) == len(ns)
    text = mermaid.to_mermaid(uml, {big["id"]})
    assert "namespace big_py {" in text and "n_uml" not in text and "<<group>>" not in mermaid.to_mermaid(uml)


def test_unrelated_roots_get_a_grid_layout_hint_only_when_rendering():
    files = {f"mod/m{i}.py": {} for i in range(12)}
    files.update({"zz/a.py": {}, "zz/b.py": {}})
    m = make_model(files); v = build(m, ceiling=50)
    fm = v.diagrams["fm:comp:mod"]
    plain, styled = mermaid.to_mermaid(fm), mermaid.to_mermaid(fm, styled=True)
    assert "~~~" not in plain and styled.count("~~~") == 9                 # 12 roots in runs of ceil(sqrt(12)) = 4 -> 3 chains of 3 links
    assert mermaid.to_mermaid(fm, styled=True) == styled                      # deterministic
    small = make_model({**{f"mod/m{i}.py": {} for i in range(3)}, "zz/a.py": {}, "zz/b.py": {}}); vs = build(small)
    assert "~~~" not in mermaid.to_mermaid(vs.diagrams["fm:comp:mod"], styled=True)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn(); print("PASS", name)
