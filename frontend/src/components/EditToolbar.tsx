import type { EditApi } from '../edit';

type Props = {
  edit: EditApi; view: string; setView: (v: string) => void; editable: boolean; amendName: string; setAmendName: (s: string) => void;
  onSave: () => void; onDiscard: () => void; onAddNode: () => void; saving: boolean;
};

/** The editing bar. It only exists while an edit session is running; starting one lives in the ⋯ menu. */
export default function EditToolbar({ edit, view, setView, editable, amendName, setAmendName, onSave, onDiscard, onAddNode, saving }: Props) {
  const s = edit.session;
  if (!s) return null;
  const changes = s.ops.length - s.baseline;
  return (
    <div className="edit-bar">
      <span className="chip edit-chip">{s.mode === 'amendment' ? 'Editing · amendment' : `Editing · plan “${s.name}”`}</span>
      <span className="muted small">{changes} change{changes === 1 ? '' : 's'}{s.scope.length > 1 ? ` · ${s.scope.length} diagrams` : ''}</span>
      {!editable && (
        <span className="warn small">Edits are paused: this is not the {s.mode === 'amendment' ? 'Current' : 'plan'} view.{' '}
          <button className="link-btn plain" onClick={() => setView(s.mode === 'amendment' ? 'current' : `plan:${s.planId}`)}>Go back to it</button></span>)}
      <span className="spacer" />
      <button className="btn" disabled={!editable} onClick={onAddNode}>＋ Add node</button>
      <button className="btn" disabled={!edit.canUndo} onClick={edit.undo} title="Ctrl/⌘ + Z">↶ Undo</button>
      <button className="btn" disabled={!edit.canRedo} onClick={edit.redo} title="Ctrl/⌘ + Y">↷ Redo</button>
      {s.mode === 'amendment' && <input className="amend-name" type="text" placeholder="Amendment name (optional)" value={amendName} onChange={(e) => setAmendName(e.target.value)} />}
      <button className="btn" onClick={onDiscard}>Discard</button>
      <button className="btn primary" disabled={!edit.dirty || saving} onClick={onSave}>{saving ? 'Saving…' : 'Save changes'}</button>
    </div>
  );
}
