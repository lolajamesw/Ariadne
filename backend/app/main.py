"""FastAPI app. Run from the repo root with `python run.py` (see README)."""
from __future__ import annotations
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote

from fastapi import FastAPI, HTTPException, Query
from pydantic import BaseModel

from . import annotations, config, overlays, flows, github, ingest, levels, mermaid, search, storage
from .ids import mermaid_id

app = FastAPI(title="Ariadne demo API")
_views_cache: dict[tuple, levels.Views] = {}


class UrlBody(BaseModel):
    url: str
    confirmed: bool = False


class TargetBody(BaseModel):
    type: str
    id: str


class NewThreadBody(BaseModel):
    target: TargetBody
    text: str
    plan: str | None = None      # set by edit mode (Part 5) while a plan is active; None = global comment


class TextBody(BaseModel):
    text: str


class NoteBody(BaseModel):
    text: str = ""      # empty text deletes the note


class StatusBody(BaseModel):
    status: str


class TagsBody(BaseModel):
    tags: list[str]


class DraftBody(BaseModel):
    mode: str                      # 'amendment' | 'plan'
    planId: str | None = None
    ops: list[dict] = []


class RenderBody(BaseModel):
    expanded: list[str] = []
    ceiling: int | None = None
    view: str = "current"
    draft: DraftBody | None = None


class AmendmentBody(BaseModel):
    name: str = ""
    ops: list[dict]


class PlanBody(BaseModel):
    name: str | None = None
    description: str | None = None
    ops: list[dict] | None = None


class SettingsBody(BaseModel):
    nodeCeiling: int | None = None
    leaveDiagram: str | None = None
    theme: str | None = None


def _model(owner: str, repo: str) -> dict:
    m = storage.load_model(owner, repo)
    if not m:
        raise HTTPException(404, "Repository has not been analyzed yet")
    return m


def _views(owner: str, repo: str, ceiling: int | None = None) -> tuple[dict, levels.Views]:
    model = _model(owner, repo)
    c = ceiling or storage.settings()["nodeCeiling"]
    key = (owner, repo, model["meta"]["commit"], model["meta"].get("analyzedAt"), c)
    if key not in _views_cache:
        if len(_views_cache) > 20:
            _views_cache.clear()
        _views_cache[key] = levels.build_views(model, c)
    return model, _views_cache[key]


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/settings")
def get_settings():
    return storage.settings()


@app.put("/api/settings")
def put_settings(body: SettingsBody):
    return storage.save_settings({k: v for k, v in body.model_dump().items() if v is not None})


# ---------------------------------------------------------------- repositories & ingestion
@app.get("/api/repos")
def repos():
    return storage.list_repos()


@app.delete("/api/repos/{owner}/{repo}")
def delete_repo(owner: str, repo: str):
    storage.delete_repo(owner, repo)
    return {"ok": True}


@app.post("/api/ingest/preflight")
async def preflight(body: UrlBody):
    try:
        owner, repo = github.parse_url(body.url)
        meta = await github.fetch_metadata(owner, repo)
    except github.GitHubError as e:
        raise HTTPException(e.status, str(e))
    meta["large"] = meta["sizeMb"] >= config.LARGE_REPO_MB
    meta["estimateSeconds"] = github.estimate_seconds(meta["sizeMb"])
    meta["thresholdMb"] = config.LARGE_REPO_MB
    return meta


@app.post("/api/ingest")
async def start_ingest(body: UrlBody):
    info = await preflight(body)
    if info["large"] and not body.confirmed:
        raise HTTPException(409, {"needsConfirmation": True, **info})
    meta = {k: info[k] for k in ("owner", "repo", "branch", "commit", "sizeMb")}
    return ingest.start_job(meta).to_dict()


@app.get("/api/jobs/{job_id}")
def job(job_id: str):
    j = ingest.JOBS.get(job_id)
    if not j:
        raise HTTPException(404, "Unknown job")
    return j.to_dict()


@app.post("/api/jobs/{job_id}/cancel")
def cancel(job_id: str):
    j = ingest.JOBS.get(job_id)
    if not j:
        raise HTTPException(404, "Unknown job")
    j.cancel()
    return j.to_dict()


# ---------------------------------------------------------------- viewing
def _breadcrumb(v: levels.Views, diagram_id: str) -> list[dict]:
    chain, cur, seen = [], diagram_id, set()
    while cur and cur not in seen:
        seen.add(cur)
        d = v.diagrams[cur]
        chain.append({"id": d["id"], "label": d["crumb"]})
        cur = d["parent"]
    return list(reversed(chain))


def _plans_map(owner: str, repo: str) -> dict:
    return {p["id"]: p for p in storage.list_plans(owner, repo)}


def _diagram_response(owner: str, repo: str, diagram_id: str, exp: set[str], ceiling: int | None, view: str,
                      draft: DraftBody | None, touch: bool) -> dict:
    model, v = _views(owner, repo, ceiling)
    base = v.diagrams.get(diagram_id) or flows.build(model, v, diagram_id)   # flow:/calls: are built on demand
    if not base:
        raise HTTPException(404, f"No diagram {diagram_id}")
    meta = model["meta"]
    if touch:
        meta["lastOpened"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        if diagram_id == levels.OVERVIEW_ID:  # opening the overview counts as opening the repo
            model["meta"] = meta
            storage.save_model(owner, repo, model)
    # edit mode: amendments always apply; a plan only when it is the selected view (spec section 7)
    dr = None
    if draft:
        dr = {"mode": draft.mode, "planId": draft.planId, "ops": _mutate(lambda: overlays.validate_ops(draft.ops))}
        if dr["mode"] not in ("amendment", "plan"):
            raise HTTPException(400, "Draft mode must be 'amendment' or 'plan'")
    try:
        d = overlays.effective(base, storage.load_amendments(owner, repo), view, _plans_map(owner, repo), dr)
    except KeyError:
        raise HTTPException(404, "No such plan")
    comp = v.components.get(base["compId"]) if base["compId"] else None
    id_map = {mermaid_id(n["id"]): n["id"] for n in d["nodes"]}
    id_map.update({mermaid_id(g["id"]): g["id"] for g in d.get("groups", [])})
    classes = {}
    for n in d["nodes"]:
        c = [k for k, on in (("edge", n.get("edgeCase")), ("unresolved", n.get("unresolved")), ("focus", n.get("focus"))) if on]
        c += overlays.node_classes(n)
        if c:
            classes[n["id"]] = c
    return {"diagram": d, "idMap": id_map, "classes": classes, "mermaid": mermaid.to_mermaid(d, exp, styled=True),
            "exportMermaid": mermaid.to_mermaid(d, exp), "breadcrumb": _breadcrumb(v, diagram_id),
            "component": comp, "siblings": comp["diagrams"] if comp else {}, "meta": meta, "view": view,
            "overlay": d.get("overlay", {})}


@app.get("/api/repos/{owner}/{repo}/diagram/{diagram_id:path}")
def diagram(owner: str, repo: str, diagram_id: str, expanded: str = "", ceiling: int | None = None, view: str = "current"):
    exp = {e for e in expanded.split(",") if e}
    return _diagram_response(owner, repo, unquote(diagram_id), exp, ceiling, view, None, True)


@app.post("/api/repos/{owner}/{repo}/diagram/{diagram_id:path}")
def diagram_with_draft(owner: str, repo: str, diagram_id: str, body: RenderBody):
    """Preview of an unsaved edit session: same response as GET, with the draft operations applied server-side."""
    return _diagram_response(owner, repo, unquote(diagram_id), set(body.expanded), body.ceiling, body.view, body.draft, False)


# ---------------------------------------------------------------- amendments and plans (spec section 7)
def _amend_summary(a: dict) -> dict:
    return {"id": a["id"], "name": a["name"], "createdAt": a["createdAt"], "diagrams": overlays.scope(a["ops"]), "ops": len(a["ops"])}


@app.get("/api/repos/{owner}/{repo}/amendments")
def list_amendments(owner: str, repo: str):
    _model(owner, repo)
    return [{**_amend_summary(a), "detail": a["ops"]} for a in storage.load_amendments(owner, repo)]


@app.post("/api/repos/{owner}/{repo}/amendments")
def add_amendment(owner: str, repo: str, body: AmendmentBody):
    _model(owner, repo)
    ops = _mutate(lambda: overlays.validate_ops(body.ops))
    if not ops:
        raise HTTPException(400, "Nothing to save: the draft has no changes")
    items = storage.load_amendments(owner, repo)
    a = {"id": "a_" + uuid.uuid4().hex[:8], "name": body.name.strip() or f"Amendment {len(items) + 1}",
         "createdAt": annotations.now(), "ops": ops}
    storage.save_amendments(owner, repo, items + [a])
    return _amend_summary(a)


@app.delete("/api/repos/{owner}/{repo}/amendments/{amendment_id}")
def revert_amendment(owner: str, repo: str, amendment_id: str):
    """Reverting = resetting that change to what was generated. Later amendments keep applying."""
    items = storage.load_amendments(owner, repo)
    keep = [a for a in items if a["id"] != amendment_id]
    if len(keep) == len(items):
        raise HTTPException(404, "No such amendment")
    storage.save_amendments(owner, repo, keep)
    return {"ok": True}


def _plan_summary(p: dict) -> dict:
    return {"id": p["id"], "name": p["name"], "description": p.get("description", ""), "createdAt": p["createdAt"],
            "updatedAt": p["updatedAt"], "diagrams": overlays.scope(p["ops"]), "ops": len(p["ops"])}


def _plan(owner: str, repo: str, plan_id: str) -> dict:
    try:
        p = storage.load_plan(owner, repo, plan_id)
    except ValueError:
        p = None
    if not p:
        raise HTTPException(404, "No such plan")
    return p


@app.get("/api/repos/{owner}/{repo}/plans")
def list_plans(owner: str, repo: str):
    _model(owner, repo)
    return [_plan_summary(p) for p in storage.list_plans(owner, repo)]


@app.post("/api/repos/{owner}/{repo}/plans")
def create_plan(owner: str, repo: str, body: PlanBody):
    _model(owner, repo)
    ts = annotations.now()
    n = len(storage.list_plans(owner, repo)) + 1
    p = {"id": "p_" + uuid.uuid4().hex[:8], "name": (body.name or "").strip() or f"Plan {n}", "description": (body.description or "").strip(),
         "createdAt": ts, "updatedAt": ts, "ops": _mutate(lambda: overlays.validate_ops(body.ops or []))}
    storage.save_plan(owner, repo, p)
    return _plan_summary(p)


@app.get("/api/repos/{owner}/{repo}/plans/{plan_id}")
def get_plan(owner: str, repo: str, plan_id: str):
    p = _plan(owner, repo, plan_id)
    return {**_plan_summary(p), "detail": p["ops"]}


@app.put("/api/repos/{owner}/{repo}/plans/{plan_id}")
def update_plan(owner: str, repo: str, plan_id: str, body: PlanBody):
    p = _plan(owner, repo, plan_id)
    if body.name is not None and body.name.strip():
        p["name"] = body.name.strip()
    if body.description is not None:
        p["description"] = body.description.strip()
    if body.ops is not None:
        p["ops"] = _mutate(lambda: overlays.validate_ops(body.ops))
    p["updatedAt"] = annotations.now()
    storage.save_plan(owner, repo, p)
    return {**_plan_summary(p), "detail": p["ops"]}


@app.delete("/api/repos/{owner}/{repo}/plans/{plan_id}")
def delete_plan(owner: str, repo: str, plan_id: str):
    try:
        ok = storage.delete_plan(owner, repo, plan_id)
    except ValueError:
        ok = False
    if not ok:
        raise HTTPException(404, "No such plan")
    # comments written inside the plan go with it (they were scoped to it)
    data = storage.load_comments(owner, repo)
    data["threads"] = {k: t for k, t in data.get("threads", {}).items() if t.get("plan") != plan_id}
    storage.save_comments(owner, repo, data)
    return {"ok": True}


@app.get("/api/repos/{owner}/{repo}/component/{comp_id:path}")
def component(owner: str, repo: str, comp_id: str):
    model, v = _views(owner, repo)
    c = v.components.get(unquote(comp_id))
    if not c:
        raise HTTPException(404, "No such component")
    files = [model["files"][f] for f in c["files"] if f in model["files"]]
    return {**c, "fileDetails": [{"id": f["id"], "path": f["path"], "kind": f["kind"], "lines": f["lines"],
                                   "classes": len(f["classes"]), "functions": len(f["functions"])}
                                  for f in files[:500]]}


@app.get("/api/repos/{owner}/{repo}/element/{element_id:path}")
def element(owner: str, repo: str, element_id: str):
    """Details for any stable id (file/class/function) plus the roll-up chain used for comment badges."""
    model, v = _views(owner, repo)
    eid = unquote(element_id)
    rec = model["files"].get(eid) or model["classes"].get(eid) or model["functions"].get(eid) or v.components.get(eid)
    if not rec:
        raise HTTPException(404, "Unknown element")
    chain, cur = [], v.parents.get(eid)
    while cur:
        chain.append(cur)
        cur = v.parents.get(cur)
    out = {"element": rec, "ancestors": chain, "diagram": v.locate.get(eid)}
    if eid in model["files"]:   # "a function listed in a file's detail panel" (spec 5.4)
        out["functions"] = sorted(
            ({"id": f["id"], "qualname": f["qualname"], "line": f["line"], "endLine": f["endLine"],
              "hasFlow": f["id"] in v.locate} for f in model["functions"].values() if f["file"] == eid),
            key=lambda x: x["line"])
    return out


@app.get("/api/repos/{owner}/{repo}/source")
async def source(owner: str, repo: str, path: str, start: int | None = None, end: int | None = None):
    model = _model(owner, repo)
    meta = model["meta"]
    if meta.get("localPath"):
        full = (Path(meta["localPath"]) / path).resolve()
        if not str(full).startswith(str(Path(meta["localPath"]).resolve())) or not full.is_file():
            raise HTTPException(404, "File not found")
        text = full.read_text(encoding="utf-8", errors="replace")
    else:
        try:
            text = await github.fetch_source(owner, repo, meta["commit"], path)
        except github.GitHubError as e:
            raise HTTPException(e.status, str(e))
    gh = None if meta.get("localPath") else (
        f"https://github.com/{owner}/{repo}/blob/{meta['commit']}/{path}"
        + (f"#L{start}-L{end}" if start and end else ""))
    return {"path": path, "text": text, "commit": meta["commit"], "githubUrl": gh, "start": start, "end": end}


@app.get("/api/repos/{owner}/{repo}/search-index")
def search_index(owner: str, repo: str, plan: str | None = None):
    model, v = _views(owner, repo)
    threads = annotations.visible_threads(storage.load_comments(owner, repo), plan)
    ann = annotations.search_annotations(threads, storage.load_notes(owner, repo))
    return search.build_index(model, v, _breadcrumb, ann)


# ---------------------------------------------------------------- comments, notes, tags (spec section 8)
def _annotations_payload(owner: str, repo: str, plan: str | None) -> dict:
    _, v = _views(owner, repo)
    threads = annotations.visible_threads(storage.load_comments(owner, repo), plan)
    notes = storage.load_notes(owner, repo)
    return {"threads": threads, "notes": notes.get("notes", {}), "tags": notes.get("tags", {}),
            "counts": annotations.compute_counts(threads, v), "presets": annotations.PRESET_TAGS}


def _mutate(fn):
    """Run an annotation edit, mapping validation errors to HTTP errors."""
    try:
        return fn()
    except (annotations.AnnotationError, overlays.OverlayError) as e:
        raise HTTPException(400, str(e))
    except KeyError:
        raise HTTPException(404, "Unknown comment thread")


@app.get("/api/repos/{owner}/{repo}/annotations")
def get_annotations(owner: str, repo: str, plan: str | None = None):
    _model(owner, repo)
    return _annotations_payload(owner, repo, plan)


@app.post("/api/repos/{owner}/{repo}/comments")
def add_thread(owner: str, repo: str, body: NewThreadBody):
    _model(owner, repo)
    data = storage.load_comments(owner, repo)
    _mutate(lambda: annotations.new_thread(data, body.target.model_dump(), body.text, body.plan))
    storage.save_comments(owner, repo, data)
    return _annotations_payload(owner, repo, body.plan)


@app.post("/api/repos/{owner}/{repo}/comments/{thread_id}/reply")
def reply_thread(owner: str, repo: str, thread_id: str, body: TextBody, plan: str | None = None):
    data = storage.load_comments(owner, repo)
    _mutate(lambda: annotations.reply(data, thread_id, body.text))
    storage.save_comments(owner, repo, data)
    return _annotations_payload(owner, repo, plan)


@app.post("/api/repos/{owner}/{repo}/comments/{thread_id}/status")
def thread_status(owner: str, repo: str, thread_id: str, body: StatusBody, plan: str | None = None):
    data = storage.load_comments(owner, repo)
    _mutate(lambda: annotations.set_status(data, thread_id, body.status))
    storage.save_comments(owner, repo, data)
    return _annotations_payload(owner, repo, plan)


@app.put("/api/repos/{owner}/{repo}/notes/{element_id:path}")
def put_note(owner: str, repo: str, element_id: str, body: NoteBody, plan: str | None = None):
    _model(owner, repo)
    notes = storage.load_notes(owner, repo)
    _mutate(lambda: annotations.set_note(notes, unquote(element_id), body.text))
    storage.save_notes(owner, repo, notes)
    return _annotations_payload(owner, repo, plan)


@app.put("/api/repos/{owner}/{repo}/tags/{element_id:path}")
def put_tags(owner: str, repo: str, element_id: str, body: TagsBody, plan: str | None = None):
    _model(owner, repo)
    notes = storage.load_notes(owner, repo)
    _mutate(lambda: annotations.set_tags(notes, unquote(element_id), body.tags))
    storage.save_notes(owner, repo, notes)
    return _annotations_payload(owner, repo, plan)


# Serve the built frontend (npm run build) from the same port when present.
_dist = Path(__file__).resolve().parents[2] / "frontend" / "dist"
if _dist.exists():
    from fastapi.staticfiles import StaticFiles
    app.mount("/", StaticFiles(directory=_dist, html=True), name="frontend")
