import { useEffect, useMemo, useState } from 'react';
import { api, enc } from '../api';
import { newId } from '../edit';
import type { DEdge, DGroup, DNode, Diagram, Op, SearchItem } from '../types';

export type Editor = { editable: boolean; push: (...ops: Op[]) => void; owner: string; repo: string; reason: string };
type Props = { editor: Editor; d: Diagram; node: DNode | null; group: DGroup | null; onSelect: (id: string | null) => void };

/** Downstream = everything reachable from the node along the diagram's edges (used to mark a whole path). */
function downstream(d: Diagram, start: string): string[] {
  const seen = new Set([start]), stack = [start];
  while (stack.length) {
    const x = stack.pop()!;
    for (const e of d.edges) if (e.source === x && !seen.has(e.target)) { seen.add(e.target); stack.push(e.target); }
  }
  return [...seen];
}

function FunctionPicker({ owner, repo, onPick }: { owner: string; repo: string; onPick: (it: SearchItem) => void }) {
  const [items, setItems] = useState<SearchItem[]>([]);
  const [q, setQ] = useState('');
  useEffect(() => { api<SearchItem[]>(`/repos/${enc(owner)}/${enc(repo)}/search-index`).then((r) => setItems(r.filter((i) => i.type === 'function'))).catch(() => {}); }, [owner, repo]);
  const shown = useMemo(() => (q.trim() ? items.filter((i) => (i.name + ' ' + i.path).toLowerCase().includes(q.toLowerCase())).slice(0, 8) : []), [q, items]);
  return (
    <>
      <input type="text" value={q} placeholder="Search for the function it really calls…" onChange={(e) => setQ(e.target.value)} />
      <div className="list">{shown.map((i) => (
        <button key={i.id} className="list-row" onClick={() => onPick(i)}><span className="mono">{i.name}</span><span className="muted small">{i.path}</span></button>))}</div>
    </>
  );
}

export default function EditPanel({ editor, d, node, group, onSelect }: Props) {
  const { push, editable } = editor;
  const [label, setLabel] = useState(node?.label ?? ''), [desc, setDesc] = useState(node?.description ?? ''), [tags, setTags] = useState((node?.tags ?? []).join(', '));
  useEffect(() => { setLabel(node?.label ?? ''); setDesc(node?.description ?? ''); setTags((node?.tags ?? []).join(', ')); }, [node?.id, node?.label, node?.description]);
  const [newLabel, setNewLabel] = useState(''), [newDesc, setNewDesc] = useState('');
  const [linkTo, setLinkTo] = useState(''), [linkKind, setLinkKind] = useState<string>('manual'), [linkLabel, setLinkLabel] = useState('');
  const [mergeIds, setMergeIds] = useState<string[]>([]), [mergeLabel, setMergeLabel] = useState('');
  const [splitting, setSplitting] = useState(false);
  const [parts, setParts] = useState<[string, string]>(['', '']);
  const [edgeSide, setEdgeSide] = useState<Record<string, 0 | 1>>({}), [memberSide, setMemberSide] = useState<Record<string, 0 | 1>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  useEffect(() => { setLinkTo(''); setMergeIds([]); setMergeLabel(''); setSplitting(false); setEdits({}); }, [node?.id]);

  const op = (o: Omit<Op, 'diagram'>): Op => ({ ...o, diagram: d.id }) as Op;
  if (!editable) return <p className="muted small">{editor.reason}</p>;
  if (group) return <p className="muted small">Groups only organise the layout. Select one of its members to edit it.</p>;

  if (!node) {
    return (
      <>
        <h3>Add a node</h3>
        <input type="text" placeholder="Label" value={newLabel} onChange={(e) => setNewLabel(e.target.value)} />
        <textarea rows={2} placeholder="Description (optional)" value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
        <button className="btn primary" disabled={!newLabel.trim()} onClick={() => { push(op({ op: 'add_node', id: newId(), label: newLabel.trim(), description: newDesc.trim() })); setNewLabel(''); setNewDesc(''); }}>Add node</button>
        <p className="muted small">Select a node on the canvas to rename it, link it, merge, split or remove it.</p>
      </>
    );
  }

  const touching: { e: DEdge; other: string; out: boolean }[] = [
    ...d.edges.filter((e) => e.source === node.id).map((e) => ({ e, other: d.nodes.find((n) => n.id === e.target)?.label ?? e.target, out: true })),
    ...d.edges.filter((e) => e.target === node.id).map((e) => ({ e, other: d.nodes.find((n) => n.id === e.source)?.label ?? e.source, out: false })),
  ];
  const others = d.nodes.filter((n) => n.id !== node.id);
  const canResolve = !!node.unresolved;
  const members = node.members ?? [];
  const startSplit = () => { setSplitting(true); setParts([`${node.label} A`, `${node.label} B`]); setEdgeSide({}); setMemberSide({}); };

  return (
    <>
      <h3>{node.label}</h3>
      <h4>Text</h4>
      <input type="text" value={label} onChange={(e) => setLabel(e.target.value)} />
      <textarea rows={2} placeholder="Description" value={desc} onChange={(e) => setDesc(e.target.value)} />
      {node.type === 'component' && <input type="text" value={tags} placeholder="Role tags, comma separated" onChange={(e) => setTags(e.target.value)} />}
      <button className="btn" disabled={!label.trim() || (label.trim() === node.label && desc.trim() === (node.description ?? '') && tags === (node.tags ?? []).join(', '))}
              onClick={() => push(op({ op: 'edit_node', id: node.id, label: label.trim(), description: desc.trim(),
                                       ...(node.type === 'component' ? { tags: tags.split(',').map((t) => t.trim()).filter(Boolean) } : {}) }))}>Apply</button>

      <h4>Links ({touching.length})</h4>
      {touching.length === 0 && <div className="muted small">No links yet.</div>}
      {touching.map(({ e, other, out }) => (
        <div key={e.id} className="edit-link">
          <span className="mono small">{out ? '→' : '←'} {other} <span className="muted">({e.kind})</span></span>
          <div className="row">
            <input type="text" placeholder="label" value={edits[e.id] ?? e.label} onChange={(ev) => setEdits({ ...edits, [e.id]: ev.target.value })} />
            <button className="btn" disabled={(edits[e.id] ?? e.label) === e.label} onClick={() => push(op({ op: 'edit_link', id: e.id, label: edits[e.id] }))}>Set</button>
            {e.kind === 'call_unresolved' && <button className="btn" title="Confirm this call as resolved" onClick={() => push(op({ op: 'resolve_call', id: e.id }))}>Confirm</button>}
            <button className="btn" onClick={() => push(op({ op: 'remove_link', id: e.id }))}>Remove</button>
          </div>
        </div>))}
      <h4>Add a link from here</h4>
      <select value={linkTo} onChange={(e) => setLinkTo(e.target.value)}>
        <option value="">Choose a target…</option>
        {others.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
      </select>
      <div className="row">
        <select value={linkKind} onChange={(e) => setLinkKind(e.target.value)}>
          <option value="manual">solid</option><option value="manual_dashed">dashed</option>{d.kind === 'uml' && <option value="inherit">inherits</option>}
        </select>
        <input type="text" placeholder="label (optional)" value={linkLabel} onChange={(e) => setLinkLabel(e.target.value)} />
      </div>
      <button className="btn" disabled={!linkTo} onClick={() => { push(op({ op: 'add_link', source: node.id, target: linkTo, kind: linkKind, label: linkLabel.trim() })); setLinkTo(''); setLinkLabel(''); }}>Add link</button>

      {canResolve && (
        <>
          <h4>Resolve this call</h4>
          <p className="muted small">Dynamic or ambiguous. Say which function it really calls and the node will open that function's flowchart.</p>
          <FunctionPicker owner={editor.owner} repo={editor.repo} onPick={(it) => push(op({ op: 'resolve_call', id: node.id, target: it.id, label: it.name }))} />
        </>
      )}
      {(node.type === 'step' || node.type === 'function') && (
        <>
          <h4>Mark path</h4>
          <div className="row wrap">
            <button className="btn" onClick={() => push(op({ op: 'mark_path', ids: [node.id], as: 'edge' }))}>Edge case: this node</button>
            <button className="btn" onClick={() => push(op({ op: 'mark_path', ids: downstream(d, node.id), as: 'edge' }))}>Edge case: this and what follows</button>
            <button className="btn" onClick={() => push(op({ op: 'mark_path', ids: [node.id], as: 'main' }))}>Main path: this node</button>
            <button className="btn" onClick={() => push(op({ op: 'mark_path', ids: downstream(d, node.id), as: 'main' }))}>Main path: this and what follows</button>
          </div>
        </>
      )}

      <h4>Merge with other nodes</h4>
      <div className="check-list">
        {others.slice(0, 60).map((n) => (
          <label key={n.id} className="check"><input type="checkbox" checked={mergeIds.includes(n.id)}
            onChange={(e) => setMergeIds(e.target.checked ? [...mergeIds, n.id] : mergeIds.filter((x) => x !== n.id))} /> {n.label}</label>))}
      </div>
      <input type="text" placeholder="Label for the merged node" value={mergeLabel} onChange={(e) => setMergeLabel(e.target.value)} />
      <button className="btn" disabled={!mergeIds.length || !mergeLabel.trim()}
              onClick={() => { push(op({ op: 'merge_nodes', ids: [node.id, ...mergeIds], id: newId(), label: mergeLabel.trim() })); onSelect(null); }}>Merge {mergeIds.length + 1} nodes</button>

      <h4>Split into two</h4>
      {!splitting ? <button className="btn" onClick={startSplit}>Split this node…</button> : (
        <>
          <div className="row"><input type="text" value={parts[0]} onChange={(e) => setParts([e.target.value, parts[1]])} /><input type="text" value={parts[1]} onChange={(e) => setParts([parts[0], e.target.value])} /></div>
          {touching.map(({ e, other, out }) => (
            <div key={e.id} className="row split-row"><span className="mono small grow">{out ? '→' : '←'} {other}</span>
              <select value={edgeSide[e.id] ?? 0} onChange={(ev) => setEdgeSide({ ...edgeSide, [e.id]: +ev.target.value as 0 | 1 })}><option value={0}>{parts[0] || 'A'}</option><option value={1}>{parts[1] || 'B'}</option></select></div>))}
          {members.map((m) => (
            <div key={m.id} className="row split-row"><span className="small grow">{m.label}</span>
              <select value={memberSide[m.id] ?? 0} onChange={(ev) => setMemberSide({ ...memberSide, [m.id]: +ev.target.value as 0 | 1 })}><option value={0}>{parts[0] || 'A'}</option><option value={1}>{parts[1] || 'B'}</option></select></div>))}
          <p className="muted small">Both new nodes keep a link back to “{node.label}”.</p>
          <div className="row">
            <button className="btn primary" disabled={!parts[0].trim() || !parts[1].trim()} onClick={() => {
              const side = (m: Record<string, 0 | 1>, ids: string[], s: 0 | 1) => ids.filter((i) => (m[i] ?? 0) === s);
              push(op({ op: 'split_node', id: node.id, parts: [0, 1].map((s) => ({
                id: newId(), label: parts[s].trim(), edges: side(edgeSide, touching.map((t) => t.e.id), s as 0 | 1), members: side(memberSide, members.map((m) => m.id), s as 0 | 1) })) }));
              onSelect(null);
            }}>Split</button>
            <button className="btn" onClick={() => setSplitting(false)}>Cancel</button>
          </div>
        </>
      )}

      <h4>Remove</h4>
      <button className="btn danger" onClick={() => { push(op({ op: 'remove_node', id: node.id })); onSelect(null); }}>Remove “{node.label}” from this diagram</button>
      <p className="muted small">Removing hides it here only; the generated model is never changed.</p>
    </>
  );
}
