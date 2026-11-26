import { useEffect, useState } from 'react';
import type { AnnotationApi } from '../annotations';
import type { DEdge, Target, Thread } from '../types';

type Link = { edge: DEdge; other: string; outgoing: boolean };
type Props = { api: AnnotationApi; target: Target; heading: string; links: Link[] };
type Filter = 'open' | 'resolved' | 'all';

const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

function Composer({ placeholder, button, onSubmit, autoFocus }: { placeholder: string; button: string; onSubmit: (t: string) => Promise<unknown>; autoFocus?: boolean }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try { await onSubmit(text); setText(''); } catch { /* the error banner shows the reason; keep the draft */ }
    setBusy(false);
  };
  return (
    <div className="composer">
      <textarea value={text} rows={2} placeholder={placeholder} autoFocus={autoFocus} onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} />
      <button className="btn primary" disabled={!text.trim() || busy} onClick={send}>{button}</button>
    </div>
  );
}

function ThreadCard({ t, api }: { t: Thread; api: AnnotationApi }) {
  const [replying, setReplying] = useState(false);
  return (
    <div className={t.status === 'resolved' ? 'thread resolved' : 'thread'}>
      {t.comments.map((c, i) => (
        <div key={c.id} className={i ? 'cmt reply' : 'cmt'}>
          <div className="cmt-time muted small">{when(c.createdAt)}{i === 0 && t.status === 'resolved' && <span className="chip done">resolved</span>}</div>
          <div className="cmt-text">{c.text}</div>
        </div>
      ))}
      <div className="thread-actions">
        {!replying && <button className="link-btn plain" onClick={() => setReplying(true)}>Reply</button>}
        <button className="link-btn plain" onClick={() => api.setStatus(t.id, t.status === 'open' ? 'resolved' : 'open')}>
          {t.status === 'open' ? 'Resolve' : 'Reopen'}</button>
      </div>
      {replying && <Composer placeholder="Write a reply…" button="Reply" autoFocus
                             onSubmit={async (x) => { await api.reply(t.id, x); setReplying(false); }} />}
    </div>
  );
}

export default function CommentsPanel({ api, target, heading, links }: Props) {
  const [filter, setFilter] = useState<Filter>('open');
  const [link, setLink] = useState<Link | null>(null);   // when set, the panel shows that connection's threads instead
  useEffect(() => setLink(null), [target.id, target.type]);

  const ann = api.data;
  const active: Target = link ? { type: 'link', id: link.edge.id } : target;
  const mine = (ann?.threads ?? []).filter((t) => t.target.type === active.type && t.target.id === active.id);
  const shown = mine.filter((t) => filter === 'all' || t.status === filter);
  const nOpen = mine.filter((t) => t.status === 'open').length;
  const countOn = (id: string) => (ann?.threads ?? []).filter((t) => t.target.type === 'link' && t.target.id === id && t.status === 'open').length;

  return (
    <>
      {link ? (
        <>
          <button className="link-btn plain" onClick={() => setLink(null)}>← {heading}</button>
          <h3>Connection</h3>
          <p className="small mono">{link.outgoing ? '→' : '←'} {link.other} <span className="muted">({link.edge.kind})</span></p>
        </>
      ) : (
        <><div className="muted small">Comments on</div><h3>{heading}</h3></>
      )}
      {api.error && <div className="error small">{api.error}</div>}
      <div className="filter-row">
        {(['open', 'resolved', 'all'] as Filter[]).map((f) => (
          <button key={f} className={filter === f ? 'chip on' : 'chip'} onClick={() => setFilter(f)}>
            {f}{f === 'open' ? ` (${nOpen})` : f === 'resolved' ? ` (${mine.length - nOpen})` : ` (${mine.length})`}</button>
        ))}
      </div>
      {!ann && <div className="muted small">Loading…</div>}
      {ann && shown.length === 0 && <div className="muted small pad-v">{mine.length ? `No ${filter} threads here.` : 'No comments yet.'}</div>}
      {shown.map((t) => <ThreadCard key={t.id} t={t} api={api} />)}
      <h4>New thread</h4>
      <Composer placeholder={active.type === 'diagram' ? 'Comment on this whole diagram…' : active.type === 'link' ? 'Comment on this connection…' : 'Comment on this element…'}
                button="Comment" onSubmit={(x) => api.addThread(active, x)} />
      <div className="muted small">Ctrl/⌘ + Enter to send. Comments are shared and carry a timestamp but no author.</div>
      {!link && target.type === 'node' && links.length > 0 && (
        <>
          <h4>Connections ({links.length})</h4>
          <div className="list">
            {links.map((l) => (
              <button key={l.edge.id} className="list-row" onClick={() => setLink(l)} title="Comment on this connection">
                <span className="mono">{l.outgoing ? '→' : '←'} {l.other}</span>
                <span className="muted small">{l.edge.kind}{countOn(l.edge.id) ? ` · 💬 ${countOn(l.edge.id)}` : ''}</span>
              </button>))}
          </div>
        </>
      )}
    </>
  );
}
