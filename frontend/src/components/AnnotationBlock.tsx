import { useState } from 'react';
import type { AnnotationApi } from '../annotations';

/** Tags (free-text chips with presets) and the persistent note for one element. Both follow the element (spec section 8). */
export default function AnnotationBlock({ api, elementId }: { api: AnnotationApi; elementId: string }) {
  const ann = api.data;
  const tags = ann?.tags[elementId] ?? [];
  const saved = ann?.notes[elementId]?.text ?? '';
  const [draft, setDraft] = useState<string | null>(null);   // null = untouched, shows the saved note
  const [tagText, setTagText] = useState('');
  if (!ann) return null;
  const text = draft ?? saved;
  const addTag = (t: string) => { const v = t.trim(); if (v) api.setTags(elementId, [...tags, v]).catch(() => {}); setTagText(''); };

  return (
    <>
      <h4>Your tags</h4>
      <div className="chips">
        {tags.map((t) => (
          <span key={t} className="chip tag user">{t}
            <button className="x" title="Remove tag" onClick={() => api.setTags(elementId, tags.filter((x) => x !== t)).catch(() => {})}>×</button></span>))}
        {tags.length === 0 && <span className="muted small">None yet</span>}
      </div>
      <input type="text" className="tag-input" value={tagText} placeholder="Add a tag and press Enter" maxLength={30}
             onChange={(e) => setTagText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addTag(tagText); }} />
      <div className="chips presets">
        {ann.presets.filter((p) => !tags.some((t) => t.toLowerCase() === p.toLowerCase())).map((p) => (
          <button key={p} className="chip" onClick={() => addTag(p)}>+ {p}</button>))}
      </div>
      <h4>Note</h4>
      <textarea className="note-input" rows={4} value={text} placeholder="Documentation that stays with this element…"
                onChange={(e) => setDraft(e.target.value)} />
      <div className="row">
        <button className="btn" disabled={draft === null || draft.trim() === saved} onClick={() => api.setNote(elementId, draft ?? '').then(() => setDraft(null)).catch(() => {})}>Save note</button>
        {draft !== null && draft.trim() !== saved && <button className="link-btn plain" onClick={() => setDraft(null)}>Discard</button>}
        {saved && draft === null && <span className="muted small">Saved {new Date(ann.notes[elementId].updatedAt).toLocaleDateString()}</span>}
      </div>
    </>
  );
}
