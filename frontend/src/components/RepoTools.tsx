import { useEffect, useRef, useState } from 'react';
import { api, apiText, enc, post } from '../api';
import { hashFor } from '../routes';
import type { EditApi } from '../edit';
import type { DiagramResponse, EditMode, ImportReport, Job, Orphans, PlanSummary, UpdateResult } from '../types';

type Props = {
  owner: string; repo: string; diagramId: string; view: string; selected: string | null; data: DiagramResponse | null; svg: string; dark: boolean;
  onRefresh: () => void;   // the model, saved work or both changed: reload the diagram, plans, comments and search
};

function download(name: string, text: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const slug = (s: string) => s.replace(/[^A-Za-z0-9_.-]+/g, '_');

/** Render a Mermaid SVG into a PNG. Browsers differ on drawing SVGs that contain HTML labels, hence the explicit error. */
async function svgToPng(svg: string, dark: boolean): Promise<Blob> {
  const el = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  const vb = (el.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const w = vb.length === 4 && vb[2] > 0 ? vb[2] : parseFloat(el.getAttribute('width') ?? '800');
  const h = vb.length === 4 && vb[3] > 0 ? vb[3] : parseFloat(el.getAttribute('height') ?? '600');
  el.setAttribute('width', String(w)); el.setAttribute('height', String(h));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(el)], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('This browser could not draw the diagram to an image. Use SVG instead.')); img.src = url; });
    const scale = Math.min(2, 8000 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = dark ? '#28282b' : '#f6efe1'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('PNG export failed (the image may be too large).'))), 'image/png'));
  } finally { URL.revokeObjectURL(url); }
}

type MenuProps = {
  edit: EditApi; setView: (v: string) => void; onStart: (mode: EditMode, plan?: PlanSummary | 'new', name?: string) => void;
  onManage: () => void; onReset: () => void;
};

export default function RepoTools({ owner, repo, diagramId, view, selected, data, svg, dark, onRefresh, edit, setView, onStart, onManage, onReset }: Props & MenuProps) {
  const base = `/repos/${enc(owner)}/${enc(repo)}`;
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [planName, setPlanName] = useState('');
  const [modal, setModal] = useState<'update' | 'import' | 'orphans' | null>(null);
  const [orphanCount, setOrphanCount] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const flash = (m: string) => { setNote(m); setTimeout(() => setNote(''), 3500); };
  const refreshOrphans = () => api<Orphans>(`${base}/orphans`).then((o) => setOrphanCount(o.count)).catch(() => {});
  useEffect(() => { refreshOrphans(); }, [owner, repo]);
  useEffect(() => {   // close on any click outside the menu
    if (!open) return;
    const h = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);

  const name = `${slug(owner)}__${slug(repo)}__${slug(diagramId)}`;
  const run = (f: () => Promise<void> | void) => async () => { setOpen(false); try { await f(); } catch (e) { flash((e as Error).message); } };
  const item = (label: string, onClick: () => void, opts: { hint?: string; disabled?: boolean } = {}) => (
    <button className="menu-item" disabled={opts.disabled} onClick={onClick}><strong>{label}</strong>{opts.hint && <span className="muted small">{opts.hint}</span>}</button>);

  return (
    <div className="menu-wrap" ref={wrap}>
      {note && <span className="muted small menu-note">{note}</span>}
      <button className={'icon-btn more' + (orphanCount ? ' has-warn' : '')} title="View, edit, share and export" onClick={() => setOpen(!open)}>⋯</button>
      {open && (
        <div className="menu right">
          <div className="menu-head">View</div>
          <div className="menu-row">
            <select value={view} onChange={(e) => { setView(e.target.value); setOpen(false); }}>
              <option value="current">Current</option>
              {edit.plans.map((p) => <option key={p.id} value={`plan:${p.id}`}>Plan: {p.name}</option>)}
              {edit.plans.map((p) => <option key={'d' + p.id} value={`diff:${p.id}`}>Diff: Current → {p.name}</option>)}
            </select>
          </div>
          {item('Reset view', run(onReset), { hint: 'Fit the diagram and collapse expanded bundles' })}

          <div className="menu-head">Edit</div>
          {edit.session
            ? <div className="menu-row muted small">Editing in progress. Save or discard to start another.</div>
            : <>
                {item('Edit as an amendment', run(() => onStart('amendment')), { hint: 'Correct how this describes the code today. Shows for everyone.' })}
                {edit.plans.map((p) => item(`Edit plan: ${p.name}`, run(() => onStart('plan', p)), { hint: `${p.ops} change${p.ops === 1 ? '' : 's'}` }))}
                <div className="menu-row"><input type="text" placeholder="New plan name" value={planName} onChange={(e) => setPlanName(e.target.value)} />
                  <button className="btn" onClick={run(() => { onStart('plan', 'new', planName); setPlanName(''); })}>Create</button></div>
              </>}
          {item('Amendments & plans…', run(onManage), { hint: 'Revert amendments, rename or delete plans' })}

          <div className="menu-head">Share and export</div>
          {item('Copy link', run(async () => {
            await navigator.clipboard.writeText(location.origin + location.pathname + hashFor(owner, repo, diagramId, { node: selected, view }));
            flash(selected ? 'Link to this diagram and node copied' : 'Link to this diagram copied');
          }), { hint: 'This diagram, the selected node and the view' })}
          {item('Copy Mermaid', run(async () => { await navigator.clipboard.writeText(data!.exportMermaid); flash('Mermaid copied'); }), { disabled: !data })}
          {item('Download Mermaid (.mmd)', run(() => download(name + '.mmd', data!.exportMermaid + '\n', 'text/plain')), { disabled: !data })}
          {item('All diagrams as Markdown', run(async () => download(`${slug(owner)}__${slug(repo)}.mermaid.md`, await apiText(`${base}/export/mermaid?view=${enc(view)}`), 'text/markdown')), { hint: 'Stable order, ready to commit' })}
          {item('Download SVG', run(() => download(name + '.svg', svg, 'image/svg+xml')), { disabled: !svg })}
          {item('Download PNG', run(async () => download(name + '.png', await svgToPng(svg, dark), 'image/png')), { disabled: !svg })}
          {item('Export my work (bundle)', run(async () => download(`${slug(owner)}__${slug(repo)}.ariadne-bundle.json`, JSON.stringify(await api(`${base}/export/bundle`), null, 2), 'application/json')), { hint: 'Amendments, plans, comments, notes, tags' })}
          {item('Import a bundle…', () => { setOpen(false); setModal('import'); })}

          <div className="menu-head">Repository</div>
          {item('Update from GitHub…', () => { setOpen(false); setModal('update'); }, { hint: 'Check for a newer commit' })}
          {item(`Orphaned items${orphanCount ? ` (${orphanCount})` : ''}`, () => { setOpen(false); setModal('orphans'); }, { hint: 'Saved work whose target no longer exists' })}
        </div>
      )}
      {modal === 'update' && <UpdateModal base={base} onClose={() => { setModal(null); refreshOrphans(); }} onDone={() => { onRefresh(); refreshOrphans(); }} onOrphans={() => setModal('orphans')} />}
      {modal === 'import' && <ImportModal base={base} onClose={() => setModal(null)} onDone={() => { onRefresh(); refreshOrphans(); }} />}
      {modal === 'orphans' && <OrphansModal base={base} onClose={() => { setModal(null); refreshOrphans(); onRefresh(); }} />}
    </div>
  );
}

function Files({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return <details><summary>{title} ({items.length})</summary><div className="mono small file-list">{items.slice(0, 200).map((f) => <div key={f}>{f}</div>)}{items.length > 200 && <div>…</div>}</div></details>;
}

function UpdateModal({ base, onClose, onDone, onOrphans }: { base: string; onClose: () => void; onDone: () => void; onOrphans: () => void }) {
  const [res, setRes] = useState<UpdateResult | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [err, setErr] = useState('');
  const [orphans, setOrphans] = useState<number | null>(null);
  const started = useRef(false);
  const finished = useRef(false);
  const summary = job?.summary ?? res?.summary ?? null;

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    post<UpdateResult>(`${base}/update`).then((r) => { setRes(r); setJob(r.job); if (!r.job) finish(); }).catch((e) => setErr((e as Error).message));
  }, []);
  useEffect(() => {
    if (!job || job.status !== 'running') { if (job?.status === 'done') finish(); return; }
    const t = setInterval(async () => { try { setJob(await api<Job>(`/jobs/${job.id}`)); } catch (e) { setErr((e as Error).message); } }, 700);
    return () => clearInterval(t);
  }, [job?.id, job?.status]);
  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    onDone();
    api<Orphans>(`${base}/orphans`).then((o) => setOrphans(o.count)).catch(() => {});
  };
  const cancel = async () => { if (job) setJob(await post<Job>(`/jobs/${job.id}/cancel`)); };
  const running = !!job && job.status === 'running';
  const changed = summary ? summary.added.length + summary.removed.length + summary.changed.length : 0;

  return (
    <div className="modal-backdrop" onClick={() => !running && onClose()}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Update from GitHub</h3>
        {err && <div className="error">{err}</div>}
        {!res && !err && <p className="muted">Checking for a newer commit…</p>}
        {res?.upToDate && !summary && <p>Already up to date. Nothing was changed.</p>}
        {job && (
          <div className="progress">
            <ol className="stages">{job.stages.map((s, i) => <li key={s} className={i < job.stageIndex || job.status === 'done' ? 'done' : i === job.stageIndex ? 'now' : ''}>{s}</li>)}</ol>
            <div className="bar"><div style={{ width: `${Math.round(((Math.max(0, job.stageIndex) + job.progress) / job.stages.length) * 100)}%` }} /></div>
            {running && <button className="btn" onClick={cancel}>Cancel</button>}
            {job.status === 'cancelled' && <div className="muted">{job.message}</div>}
            {job.status === 'error' && <div className="error">{job.message}</div>}
          </div>
        )}
        {summary && (
          <>
            <p>{changed === 0 ? 'The files are unchanged.' : `${changed} file${changed === 1 ? '' : 's'} changed.`} {summary.mode === 'incremental'
              ? `Re-parsed ${summary.reparsed}, reused ${summary.reused} unchanged.` : `Re-parsed everything (${summary.reparsed} files): GitHub's compare could not be used.`}</p>
            <Files title="Added" items={summary.added} /><Files title="Changed" items={summary.changed} /><Files title="Removed" items={summary.removed} />
            {orphans !== null && (orphans > 0
              ? <p className="warn">{orphans} saved item{orphans === 1 ? '' : 's'} no longer point at anything. <button className="link-btn plain" onClick={onOrphans}>Review orphaned items</button></p>
              : <p className="muted small">All your saved work still applies.</p>)}
          </>
        )}
        <div className="row end"><button className="btn primary" disabled={running} onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

function ImportModal({ base, onClose, onDone }: { base: string; onClose: () => void; onDone: () => void }) {
  const [bundle, setBundle] = useState<any>(null);
  const [fileName, setFileName] = useState('');
  const [replace, setReplace] = useState(false);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [err, setErr] = useState('');
  const pick = async (f: File | undefined) => {
    setErr(''); setReport(null);
    if (!f) return;
    try { setBundle(JSON.parse(await f.text())); setFileName(f.name); } catch { setBundle(null); setErr('That file is not valid JSON.'); }
  };
  const run = async () => {
    try { setReport(await post<ImportReport>(`${base}/import/bundle`, { bundle, replace })); onDone(); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Import a bundle</h3>
        <input type="file" accept=".json,application/json" onChange={(e) => pick(e.target.files?.[0])} />
        {bundle && <p className="muted small">{fileName}: {bundle.amendments?.length ?? 0} amendments, {bundle.plans?.length ?? 0} plans, {bundle.comments?.length ?? 0} comment threads{bundle.repo ? ` from ${bundle.repo.owner}/${bundle.repo.repo}` : ''}.</p>}
        <label className="check"><input type="radio" checked={!replace} onChange={() => setReplace(false)} /> Merge with what is here (nothing existing is changed)</label>
        <label className="check"><input type="radio" checked={replace} onChange={() => setReplace(true)} /> Replace everything here with the bundle</label>
        {replace && <p className="warn small">Replace deletes the current amendments, plans, comments, notes and tags.</p>}
        {err && <div className="error">{err}</div>}
        {report && (
          <div>
            <p>Imported {report.amendments} amendments, {report.plans} plans, {report.threads} threads, {report.notes} notes, {report.tags} tag sets ({report.mode}).</p>
            {report.skipped.length > 0 && <details open><summary>Skipped ({report.skipped.length})</summary>{report.skipped.map((s, i) => <div key={i} className="small">{s}</div>)}</details>}
          </div>)}
        <div className="row end">
          <button className="btn" onClick={onClose}>{report ? 'Close' : 'Cancel'}</button>
          {!report && <button className="btn primary" disabled={!bundle} onClick={() => { if (!replace || confirm('Replace all existing amendments, plans, comments, notes and tags?')) run(); }}>Import</button>}
        </div>
      </div>
    </div>
  );
}

function OrphansModal({ base, onClose }: { base: string; onClose: () => void }) {
  const [o, setO] = useState<Orphans | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api<Orphans>(`${base}/orphans`).then(setO).catch((e) => setErr((e as Error).message)); }, []);
  const [busy, setBusy] = useState(false);
  const run = async (path: string, body?: unknown) => {
    setBusy(true); setErr('');
    try { setO(await post<Orphans>(`${base}${path}`, body)); }
    catch (e) { setErr(`Could not remove it: ${(e as Error).message}`); }
    setBusy(false);
  };
  const t = (x: unknown) => (Array.isArray(x) ? x.join(' → ') : String(x));
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <h3>Orphaned items</h3>
        <p className="muted small">After an update these point at code that is gone. Nothing was deleted or changed; they stay saved and return to normal if the element comes back. Renames count as a removal plus an addition.</p>
        {err && <div className="error">{err}</div>}
        {!o && !err && <p className="muted">Checking…</p>}
        {o && o.count === 0 && <p>Nothing is orphaned.</p>}
        {o && o.ops.length > 0 && <><h4>Amendment and plan operations ({o.ops.length})</h4><div className="list">{o.ops.map((r) => (
          <div key={`${r.kind}${r.ownerId}${r.index}`} className="list-row static"><div><strong>{r.kind === 'plan' ? 'Plan' : 'Amendment'} “{r.ownerName}”</strong>: {r.op} <span className="mono small">{t(r.target)}</span>
            <div className="muted small">{r.diagram} · {r.why}</div></div>
            <button className="btn" disabled={busy} onClick={() => run('/orphans/remove', { kind: 'op', ownerKind: r.kind, ownerId: r.ownerId, index: r.index })}>Remove</button></div>))}</div></>}
        {o && o.comments.length > 0 && <><h4>Comments ({o.comments.length})</h4><div className="list">{o.comments.map((c) => (
          <div key={c.id} className="list-row static"><div>{c.comments[0].text.slice(0, 140)}<div className="muted small mono">{c.target.type}: {c.target.id}</div></div>
            <button className="btn" disabled={busy} onClick={() => run('/orphans/remove', { kind: 'comment', id: c.id })}>Remove</button></div>))}</div></>}
        {o && o.notes.length > 0 && <><h4>Notes ({o.notes.length})</h4><div className="list">{o.notes.map((n) => (
          <div key={n.id} className="list-row static"><div>{n.text.slice(0, 140)}<div className="muted small mono">{n.id}</div></div>
            <button className="btn" disabled={busy} onClick={() => run('/orphans/remove', { kind: 'note', id: n.id })}>Remove</button></div>))}</div></>}
        {o && o.tags.length > 0 && <><h4>Tags ({o.tags.length})</h4><div className="list">{o.tags.map((n) => (
          <div key={n.id} className="list-row static"><div>{n.tags.join(', ')}<div className="muted small mono">{n.id}</div></div>
            <button className="btn" disabled={busy} onClick={() => run('/orphans/remove', { kind: 'tag', id: n.id })}>Remove</button></div>))}</div></>}
        <div className="row end">
          {o && o.count > 0 && <button className="btn danger" disabled={busy} onClick={() => { if (confirm(`Permanently delete all ${o.count} orphaned items?`)) run('/orphans/clear'); }}>Remove all</button>}
          <button className="btn primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
