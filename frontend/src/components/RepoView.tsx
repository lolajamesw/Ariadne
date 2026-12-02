import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, enc, post } from '../api';
import { renderMermaid } from '../mermaidRender';
import { useAnnotations } from '../annotations';
import type { EditApi } from '../edit';
import type { Badge, DiagramResponse, Mark, Op, PlanSummary } from '../types';
import ChangesModal from './ChangesModal';
import Canvas, { CanvasHandle, NodeAction } from './Canvas';
import EditToolbar from './EditToolbar';
import RepoTools from './RepoTools';
import Inspector from './Inspector';
import SourceModal from './SourceModal';

type Props = {
  owner: string; repo: string; diagramId: string; dark: boolean; ceilingVersion: number;
  focus: { id: string; nonce: number } | null;
  onNavigate: (diagramId: string) => void; onHome: () => void; onDiagram: (id: string) => void;
  onAnnotationsChanged: () => void;   // tells the search box to refetch its index (annotations are searchable)
  onModelChanged: () => void;                    // the repo was updated: rebuild everything that is derived from the model
  view: string; setView: (v: string) => void;   // 'current' | 'plan:<id>' | 'diff:<id>', kept across diagrams
  edit: EditApi;                                  // the unsaved edit session lives in App (this component remounts per diagram)
};
type Src = { path: string; start?: number; end?: number } | null;

export default function RepoView({ owner, repo, diagramId, dark, ceilingVersion, focus, onNavigate, onHome, onDiagram, onAnnotationsChanged, onModelChanged, view, setView, edit }: Props) {
  const [data, setData] = useState<DiagramResponse | null>(null);
  const [svg, setSvg] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const [resetCount, setResetCount] = useState(0);
  const [source, setSource] = useState<Src>(null);
  // Ctrl/⌘-click or middle-click on any View source button opens the file in its own window instead of the in-app panel
  const popNext = useRef(false);
  useEffect(() => {
    const h = (e: MouseEvent) => { popNext.current = e.ctrlKey || e.metaKey || e.button === 1; };
    window.addEventListener('click', h, true); window.addEventListener('auxclick', h, true);
    return () => { window.removeEventListener('click', h, true); window.removeEventListener('auxclick', h, true); };
  }, []);
  const popOut = (path: string, start?: number, end?: number) => {
    const q = new URLSearchParams({ path, ...(start ? { start: String(start) } : {}), ...(end ? { end: String(end) } : {}) });
    window.open(`${location.pathname}#/source/${enc(owner)}/${enc(repo)}?${q}`, '_blank', 'popup,width=980,height=780');
  };
  // "Previous view" follows the browser history (the leave-with-unsaved-edits guard still applies); with no history, go up one level
  const goPrevious = () => {
    const crumbs = data?.breadcrumb ?? [];
    if (history.length > 1) history.back();
    else if (crumbs.length > 1) onNavigate(crumbs[crumbs.length - 2].id);
    else onHome();
  };
  const showSource = (path: string, start?: number, end?: number) => {
    if (popNext.current) { popNext.current = false; popOut(path, start, end); } else setSource({ path, start, end });
  };
  const canvas = useRef<CanvasHandle>(null);
  // Comments, notes and tags. Comments written while a plan is selected belong to that plan (spec section 13, assumption 3).
  const planForComments = view.startsWith('plan:') || view.startsWith('diff:') ? view.split(':')[1] : null;
  const annotations = useAnnotations(owner, repo, planForComments, onAnnotationsChanged);
  const [tabReq, setTabReq] = useState<{ tab: 'details' | 'comments' | 'edit'; nonce: number } | null>(null);
  const [manage, setManage] = useState(false);
  const [amendName, setAmendName] = useState('');
  const [saving, setSaving] = useState(false);
  const [editErr, setEditErr] = useState('');
  const sess = edit.session;
  // amendments edit the shared base (view Current); a plan is edited while that plan is the selected view
  const editable = !!sess && ((sess.mode === 'amendment' && view === 'current') || (sess.mode === 'plan' && view === `plan:${sess.planId}`));
  const editor = sess ? {
    editable, push: edit.push, owner, repo,
    reason: sess.mode === 'amendment' ? 'Switch the view to Current to edit: amendments change the shared base diagram.' : 'Switch the view to the plan you are editing.',
  } : null;
  const planBase = `/repos/${enc(owner)}/${enc(repo)}`;

  const startEdit = async (mode: 'amendment' | 'plan', plan?: PlanSummary | 'new', name?: string) => {
    setEditErr('');
    try {
      if (mode === 'amendment') { edit.start('amendment', diagramId); setView('current'); }
      else if (plan === 'new') {
        const p = await edit.createPlan(name ?? '');
        await edit.reload();
        edit.start('plan', diagramId, { id: p.id, name: p.name, ops: [] }); setView(`plan:${p.id}`);
      } else if (plan) {
        const full = await api<PlanSummary & { detail: Op[] }>(`${planBase}/plans/${plan.id}`);
        edit.start('plan', diagramId, { id: plan.id, name: plan.name, ops: full.detail }); setView(`plan:${plan.id}`);
      }
      setTabReq({ tab: 'edit', nonce: Date.now() });
    } catch (e) { setEditErr((e as Error).message); }
  };
  const saveDraft = async () => {
    setSaving(true); setEditErr('');
    try { const wasAmend = sess?.mode === 'amendment'; await edit.save(amendName); setAmendName(''); if (wasAmend) setView('current'); }
    catch (e) { setEditErr((e as Error).message); }
    setSaving(false);
  };
  const discardDraft = () => { if (!edit.dirty || confirm('Discard your unsaved changes?')) edit.discard(); };
  const openComments = (id: string | null) => { setSelected(id); setTabReq({ tab: 'comments', nonce: Date.now() }); };

  const { badges, marks, diagramComment } = useMemo(() => {
    const badges: Record<string, Badge> = {}, marks: Record<string, Mark> = {};
    const ann = annotations.data;
    const dg = data?.diagram;
    if (!ann || !dg) return { badges, marks, diagramComment: null as Badge | null };
    const total = (id: string) => {
      const c = ann.counts[id];
      return c ? { open: c.ownOpen + c.subOpen, resolved: c.ownResolved + c.subResolved, own: c.ownOpen > 0 } : null;
    };
    for (const n of dg.nodes) {
      const b = total(n.id);
      if (b && (b.open || b.resolved)) badges[n.id] = b;
      const tags = ann.tags[n.id] ?? [], note = !!ann.notes[n.id];
      if (tags.length || note) marks[n.id] = { tags, note };
    }
    for (const g of dg.groups) {   // a group badge is the sum of its members, so a collapsed group never hides a discussion
      const sum: Badge = { open: 0, resolved: 0, own: false };
      for (const m of g.members) { const b = badges[m]; if (b) { sum.open += b.open; sum.resolved += b.resolved; sum.own = sum.own || b.own; } }
      if (sum.open || sum.resolved) badges[g.id] = sum;
    }
    const mine = ann.threads.filter((t) => t.target.type === 'diagram' && t.target.id === dg.id);
    const dc: Badge | null = mine.length ? { open: mine.filter((t) => t.status === 'open').length, resolved: mine.filter((t) => t.status === 'resolved').length, own: true } : null;
    return { badges, marks, diagramComment: dc };
  }, [annotations.data, data]);
  const req = useRef(0);
  const expandedKey = [...expanded].sort().join(',');

  useEffect(() => { onDiagram(diagramId); }, [diagramId]);

  useEffect(() => {
    const my = ++req.current;
    setLoading(true); setError('');
    (async () => {
      try {
        // while editing, the unsaved operations are applied server-side so the preview uses the one real implementation
        const url = `${planBase}/diagram/${enc(diagramId)}`;
        const r = edit.draft
          ? await post<DiagramResponse>(url, { expanded: [...expanded], view, draft: edit.draft })
          : await api<DiagramResponse>(`${url}?view=${enc(view)}${expandedKey ? `&expanded=${enc(expandedKey)}` : ''}`);
        const out = await renderMermaid(r.mermaid, dark ? 'dark' : 'light');
        if (my !== req.current) return;
        setData(r); setSvg(out); setLoading(false);
      } catch (e) {
        if (my !== req.current) return;
        if (e instanceof ApiError && e.status === 404 && view !== 'current') { setView('current'); return; }   // the plan was deleted
        if (e instanceof ApiError && e.status === 404 && diagramId !== 'L0') { onNavigate('L0'); return; }
        setError((e as Error).message); setLoading(false);
      }
    })();
  }, [owner, repo, diagramId, expandedKey, dark, ceilingVersion, view, edit.version]);

  // Search / deep-link focus: expand a collapsed group that contains the target, then center + highlight it.
  useEffect(() => {
    if (!focus || !data) return;
    const g = data.diagram.groups.find((x) => x.members.includes(focus.id));
    if (g && !expanded.has(g.id)) { setExpanded((s) => new Set(s).add(g.id)); return; }
    setHighlight(focus.id); setSelected(focus.id); setFocusNonce((n) => n + 1);
  }, [focus?.nonce, data]);

  // Opening or closing a bundle re-lays the diagram out, so bring the bundle back to the middle of the view afterwards.
  const toggleGroup = useCallback((id: string) => {
    setExpanded((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
    setHighlight(id); setFocusNonce((n) => n + 1);
    window.setTimeout(() => setHighlight((h) => (h === id ? null : h)), 2200);
  }, []);

  const nodeById = (id: string) => data?.diagram.nodes.find((n) => n.id === id);
  const actionsFor = (id: string): NodeAction[] => {
    if (!data) return [];
    const g = data.diagram.groups.find((x) => x.id === id);
    if (g) return [{ label: expanded.has(id) ? 'Collapse bundle' : 'Expand bundle', run: () => toggleGroup(id) }];
    const n = nodeById(id);
    if (!n) return [];
    const details: NodeAction = { label: 'Details', run: () => setSelected(id) };
    const acts: NodeAction[] = [details];
    if (n.drill && n.drill !== diagramId) acts.push({ label: n.type === 'function' || n.type === 'step' ? 'Open flowchart' : 'Dive in', run: () => onNavigate(n.drill!) });
    if (n.type !== 'component' && n.path) acts.push({ label: 'View source', run: () => setSource({ path: n.path!, start: n.meta?.line, end: n.meta?.endLine }) });
    return acts;
  };
  const open = (id: string) => {
    const g = data?.diagram.groups.find((x) => x.id === id);
    if (g) return toggleGroup(id);
    const n = nodeById(id);
    if (!n) return;
    if (n.drill && n.drill !== diagramId) onNavigate(n.drill);
    else if (n.type === 'component' || n.type === 'custom') selectNode(id);     // nothing deeper (e.g. a single file): show what it contains
    else if (n.path) showSource(n.path, n.meta?.line, n.meta?.endLine);
  };

  const d = data?.diagram;
  const kinds = useMemo(() => Object.fromEntries((d?.nodes ?? []).map((n) => [n.id, { type: n.type, tags: n.tags ?? [], role: n.role }])), [d]);
  // Shift-click builds a multi-selection. In a call graph, anything selected fades the nodes it is not linked to.
  const [multi, setMulti] = useState<string[]>([]);
  const toggleMulti = (id: string) => setMulti((m) => { const base = m.length ? m : selected ? [selected] : []; return base.includes(id) ? base.filter((x) => x !== id) : [...base, id]; });
  const fade = useMemo(() => {
    const sel = multi.length ? multi : selected ? [selected] : [];
    if (!d || d.kind !== 'callgraph' || !sel.length) return [] as string[];
    const keep = new Set(sel);
    for (const e of d.edges) { if (sel.includes(e.source)) keep.add(e.target); if (sel.includes(e.target)) keep.add(e.source); }
    return d.nodes.map((n) => n.id).filter((id) => !keep.has(id));
  }, [d, selected, multi]);
  const bundleSelected = (title: string) => {
    if (!d || multi.length < 2) return;
    if (!edit.session) edit.start('amendment', diagramId);
    if (view !== 'current' && !(edit.session?.mode === 'plan')) setView('current');
    edit.push({ op: 'add_group', diagram: d.id, ids: multi, id: 'grp:user:' + Math.random().toString(16).slice(2, 10), label: title } as Op);
    setMulti([]); setSelected(null);
  };
  const groupInfo = useMemo(() => Object.fromEntries((d?.groups ?? []).map((g) => [g.id, { label: g.label, count: g.members.length, open: expanded.has(g.id) || g.collapsed === false }])), [d, expanded]);
  const marksWithStubs = useMemo(() => {
    const out: Record<string, Mark> = { ...marks };
    for (const n of d?.nodes ?? []) if (n.stub) out[n.id] = { tags: ['not implemented', ...(marks[n.id]?.tags ?? [])], note: !!marks[n.id]?.note };
    return out;
  }, [marks, d]);
  // a single click shows the node's details (unless an edit session wants the Edit tab to stay up)
  const selectNode = (id: string | null) => { setMulti([]); setSelected(id); if (id && !edit.session) setTabReq({ tab: 'details', nonce: Date.now() }); };
  const unit = d?.kind === 'uml' ? 'classes' : d?.kind === 'flowchart' ? 'steps' : d?.kind === 'callgraph' ? 'functions' : d?.kind === 'filemap' || d?.kind === 'filelist' ? 'files' : 'components';

  return (
    <div className="repo-view">
      <header className="repo-header">
        <div className="nav-btns">
          <button className="icon-btn" title="Previous view" aria-label="Previous view" onClick={goPrevious}>‹</button>
          <button className="icon-btn" title="All repositories" aria-label="All repositories" onClick={onHome}>⌂</button>
        </div>
        <h2>{d ? d.title.replace(/\s*\([^)]*\)\s*$/, '') : 'Loading…'}</h2>
        <span />
      </header>
      <div className="crumbs-bar">
        <nav className="crumbs">
          <span className="crumb-repo" title={data?.meta ? `${owner}/${repo} · ${data.meta.branch}${data.meta.commit !== 'local' ? ` @ ${data.meta.commit.slice(0, 7)}` : ''}` : `${owner}/${repo}`}>{repo}</span>
          {data?.breadcrumb.map((c, i, arr) => (
            <span key={c.id}>
              <span className="sep"> › </span>
              {i === arr.length - 1 ? <strong>{c.label}</strong> : <button className="crumb" onClick={() => onNavigate(c.id)}>{c.label}</button>}
            </span>
          ))}
        </nav>
        <RepoTools owner={owner} repo={repo} diagramId={diagramId} view={view} selected={selected} data={data} svg={svg} dark={dark}
                   edit={edit} setView={setView} onStart={startEdit} onManage={() => setManage(true)}
                   onReset={() => { setResetCount((c) => c + 1); setExpanded(new Set()); setSelected(null); setHighlight(null); }}
                   onRefresh={() => { edit.reload().catch(() => {}); annotations.reload(); onAnnotationsChanged(); onModelChanged(); }} />
      </div>
      <EditToolbar edit={edit} view={view} setView={setView} editable={editable} amendName={amendName} setAmendName={setAmendName}
                   onSave={saveDraft} onDiscard={discardDraft} saving={saving}
                   onAddNode={() => { setSelected(null); setTabReq({ tab: 'edit', nonce: Date.now() }); }} />
      {editErr && <div className="warn-banner small">{editErr}</div>}
      {data?.overlay?.skipped?.length ? <div className="warn-banner small">{data.overlay.skipped.length} saved edit{data.overlay.skipped.length > 1 ? 's' : ''} no longer apply to this diagram (their target changed or is gone).</div> : null}
      {view !== 'current' && <div className="view-banner small">{view.startsWith('diff:') ? 'Diff view: green = added by the plan, amber = changed, red = removed.' : 'Showing a plan. Dashed or coloured elements are planned changes.'}{' '}
        <button className="link-btn plain" onClick={() => setView('current')}>Back to Current</button></div>}
      <div className="workspace">
        <div className="canvas-wrap">
          {error && <div className="error banner">{error}</div>}
          {loading && <div className="loading">Drawing…</div>}
          {data && (
            <Canvas ref={canvas} svg={svg} idMap={data.idMap} selectedId={selected} highlightId={highlight} nodeClasses={data.classes ?? {}} focusNonce={focusNonce}
                    fitKey={`${diagramId}#${resetCount}`} onSelect={selectNode} onOpen={open} actionsFor={actionsFor} kinds={kinds} groupInfo={groupInfo}
                    badges={badges} marks={marksWithStubs} multi={multi} fade={fade} isolated={data.isolated ?? []} onMulti={toggleMulti} diagramComment={diagramComment}
                    onBadge={(id) => openComments(id)} onDiagramComment={() => openComments(null)} />
          )}
          {d && (
            <div className="statusbar">
              <span>{d.nodes.length} {unit} · {d.edges.length} connections{d.groups.length ? ` · ${d.groups.length} groups` : ''}</span>
              <span className="muted">Double-click to dive in · Ctrl/⌘ + scroll to zoom · drag to pan</span>
            </div>
          )}
        </div>
        {data && <Inspector owner={owner} repo={repo} data={data} selectedId={selected} expanded={expanded}
                            onDive={onNavigate} onSource={showSource}
                            onToggleGroup={toggleGroup} onSelect={setSelected}
                            annotations={annotations} openTab={tabReq} editor={editor} multi={multi} onBundle={bundleSelected} />}
      </div>
      {manage && <ChangesModal owner={owner} repo={repo} edit={edit} onClose={() => setManage(false)} onChanged={() => { /* the diagram re-renders through edit.version */ }} />}
      {source && <SourceModal owner={owner} repo={repo} dark={dark} {...source} onClose={() => setSource(null)} onPopOut={() => { popOut(source.path, source.start, source.end); setSource(null); }} />}
    </div>
  );
}
