import { useState } from 'react';
import { api, enc } from '../api';
import type { EditApi } from '../edit';

/** Amendments can be reverted individually (back to what was generated); plans can be renamed or deleted. */
export default function ChangesModal({ owner, repo, edit, onClose, onChanged }: { owner: string; repo: string; edit: EditApi; onClose: () => void; onChanged: () => void }) {
  const base = `/repos/${enc(owner)}/${enc(repo)}`;
  const [err, setErr] = useState('');
  const [rename, setRename] = useState<{ id: string; name: string } | null>(null);
  const run = async (f: () => Promise<unknown>) => { try { await f(); setErr(''); await edit.reload(); onChanged(); } catch (e) { setErr((e as Error).message); } };
  const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Amendments &amp; plans</h3>
        {err && <div className="error small">{err}</div>}
        <h4>Amendments <span className="muted small">(applied to everyone, in this order)</span></h4>
        {edit.amendments.length === 0 && <p className="muted small">None yet.</p>}
        <div className="list">
          {edit.amendments.map((a, i) => (
            <div key={a.id} className="list-row static">
              <div><strong>{i + 1}. {a.name}</strong><div className="muted small">{when(a.createdAt)} · {a.ops} change{a.ops === 1 ? '' : 's'} · {a.diagrams.length} diagram{a.diagrams.length === 1 ? '' : 's'}</div></div>
              <button className="btn" onClick={() => { if (confirm(`Revert “${a.name}”? Those changes go back to what was generated.`)) run(() => api(`${base}/amendments/${a.id}`, { method: 'DELETE' })); }}>Revert</button>
            </div>))}
        </div>
        <h4>Plans</h4>
        {edit.plans.length === 0 && <p className="muted small">None yet. Use Edit diagram → New plan.</p>}
        <div className="list">
          {edit.plans.map((p) => (
            <div key={p.id} className="list-row static">
              {rename?.id === p.id ? (
                <input type="text" autoFocus value={rename.name} onChange={(e) => setRename({ id: p.id, name: e.target.value })}
                       onKeyDown={(e) => { if (e.key === 'Enter') run(async () => { await api(`${base}/plans/${p.id}`, { method: 'PUT', body: JSON.stringify({ name: rename.name }) }); setRename(null); }); }} />
              ) : (
                <div><strong>{p.name}</strong><div className="muted small">{p.ops} change{p.ops === 1 ? '' : 's'} · {p.diagrams.length} diagram{p.diagrams.length === 1 ? '' : 's'} · updated {when(p.updatedAt)}</div></div>)}
              <span className="row">
                <button className="btn" onClick={() => setRename({ id: p.id, name: p.name })}>Rename</button>
                <button className="btn" onClick={() => { if (confirm(`Delete plan “${p.name}” and the comments written inside it?`)) run(() => api(`${base}/plans/${p.id}`, { method: 'DELETE' })); }}>Delete</button>
              </span>
            </div>))}
        </div>
        <div className="row end"><button className="btn primary" onClick={onClose}>Done</button></div>
      </div>
    </div>
  );
}
