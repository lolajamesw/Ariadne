import { ReactNode, useState } from 'react';
import type { EditApi } from '../edit';
import type { EditMode, Op, PlanSummary } from '../types';

type Props = {
  edit: EditApi; view: string; setView: (v: string) => void; editable: boolean; amendName: string; setAmendName: (s: string) => void;
  onStart: (mode: EditMode, plan?: PlanSummary | 'new', name?: string) => void;
  onSave: () => void; onDiscard: () => void; onManage: () => void; onAddNode: () => void; saving: boolean; error: string;
  tools?: ReactNode;   // export, share link, update, orphans
};

/** View switcher (Current / plans / diffs) plus the Edit entry point, or the editing status once a session is running. */
export default function EditToolbar({ edit, view, setView, editable, amendName, setAmendName, onStart, onSave, onDiscard, onManage, onAddNode, saving, error, tools }: Props) {
  const [menu, setMenu] = useState(false);
  const [planName, setPlanName] = useState('');
  const s = edit.session;
  const changes = s ? s.ops.length - s.baseline : 0;

  return (
    <div className="edit-bar">
      <label className="view-switch" title="Show this diagram as it is now, or as a plan would leave it">
        <span className="muted small">View</span>
        <select value={view} onChange={(e) => setView(e.target.value)}>
          <option value="current">Current</option>
          {edit.plans.map((p) => <option key={p.id} value={`plan:${p.id}`}>Plan: {p.name}</option>)}
          {edit.plans.map((p) => <option key={'d' + p.id} value={`diff:${p.id}`}>Diff: Current → {p.name}</option>)}
        </select>
      </label>
      <button className="btn" onClick={onManage} title="Revert amendments, rename or delete plans">Amendments &amp; plans</button>
      {tools}
      <span className="spacer" />
      {!s ? (
        <div className="menu-wrap">
          <button className="btn primary" onClick={() => setMenu((m) => !m)}>✎ Edit diagram</button>
          {menu && (
            <div className="menu" onMouseLeave={() => setMenu(false)}>
              <button className="menu-item" onClick={() => { setMenu(false); onStart('amendment'); }}>
                <strong>Amendment</strong><span className="muted small">Correct or enrich how this describes the code today. Shows for everyone.</span></button>
              {edit.plans.map((p) => (
                <button key={p.id} className="menu-item" onClick={() => { setMenu(false); onStart('plan', p); }}>
                  <strong>Edit plan: {p.name}</strong><span className="muted small">{p.ops} change{p.ops === 1 ? '' : 's'}</span></button>))}
              <div className="menu-item new-plan">
                <strong>New plan</strong><span className="muted small">Describe a future or proposed state. Only shows when selected.</span>
                <div className="row"><input type="text" placeholder="Plan name" value={planName} onChange={(e) => setPlanName(e.target.value)} />
                  <button className="btn" onClick={() => { setMenu(false); onStart('plan', 'new', planName); setPlanName(''); }}>Create</button></div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <>
          <span className="chip edit-chip">{s.mode === 'amendment' ? 'Editing · amendment' : `Editing · plan “${s.name}”`}</span>
          <span className="muted small">{changes} change{changes === 1 ? '' : 's'}{s.scope.length > 1 ? ` · ${s.scope.length} diagrams` : ''}</span>
          {!editable && <span className="warn small">Switch the view to {s.mode === 'amendment' ? 'Current' : `this plan`} to edit</span>}
          <button className="btn" disabled={!editable} onClick={onAddNode}>＋ Add node</button>
          <button className="btn" disabled={!edit.canUndo} onClick={edit.undo} title="Ctrl/⌘ + Z">↶ Undo</button>
          <button className="btn" disabled={!edit.canRedo} onClick={edit.redo} title="Ctrl/⌘ + Y">↷ Redo</button>
          {s.mode === 'amendment' && <input className="amend-name" type="text" placeholder="Amendment name (optional)" value={amendName} onChange={(e) => setAmendName(e.target.value)} />}
          <button className="btn" onClick={onDiscard}>Discard</button>
          <button className="btn primary" disabled={!edit.dirty || saving} onClick={onSave}>{saving ? 'Saving…' : 'Save changes'}</button>
        </>
      )}
      {error && <span className="error small">{error}</span>}
    </div>
  );
}

export type { Op };
