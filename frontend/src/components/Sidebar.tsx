import type { ReactNode } from 'react';
import type { RepoMeta } from '../types';

type Props = {
  repos: RepoMeta[]; current: string | null; diagramId?: string | null; search: ReactNode;
  onHome: () => void; onOpen: (r: RepoMeta) => void; onHelp: () => void; onPrefs: () => void;
};

/** What to do next, depending on the level being viewed. */
function hintFor(id: string | null): string {
  if (!id) return 'Pick a repository to explore, or paste a GitHub address on the start page.';
  if (id === 'L0') return 'This is the system overview. Click a node for its details, or double-click it to open its UML diagram or file map.';
  if (id.startsWith('sub:')) return 'This component is split into parts. Click a node for details, or double-click to go deeper.';
  if (id.startsWith('uml:')) return 'Double-click a class to read its source code, or click a class and choose a method in the Details tab to see its flowchart.';
  if (id.startsWith('fm:')) return 'Double-click a file to read its source, or click it and choose a function in the Details tab to see its flowchart.';
  if (id.startsWith('fl:') || id.startsWith('filelist')) return 'Double-click a file to read it. These are files Ariadne does not parse.';
  if (id.startsWith('flow:')) return 'This is one function\'s logic. Use "Show call graph" in the Details tab to see who calls it and what it calls. Amber outlines mark edge cases.';
  if (id.startsWith('calls:')) return 'Click (Shift-click for several) to highlight what a function is linked to. Double-click one to open its flowchart.';
  return 'Click a node for details, or double-click it to go deeper.';
}

export default function Sidebar({ repos, current, diagramId, search, onHome, onOpen, onHelp, onPrefs }: Props) {
  const recent = [...repos].filter((r) => r.lastOpened).sort((a, b) => (b.lastOpened! > a.lastOpened! ? 1 : -1)).slice(0, 5);
  const row = (r: RepoMeta) => (
    <button key={r.owner + r.repo} className={current === `${r.owner}/${r.repo}` ? 'side-row on' : 'side-row'} onClick={() => onOpen(r)}>
      <span className="glyph">◈</span>{r.repo}<span className="sub">{r.owner === 'examples' ? 'example' : r.owner}</span>
    </button>
  );
  return (
    <nav className="sidebar">
      <button className="logo" onClick={onHome}><span className="logo-mark">◈</span> Ariadne</button>
      {search}
      <div className="side-section">
        <div className="side-title">Repositories <span className="count">{repos.length}</span></div>
        <div className="side-list">{repos.map(row)}</div>
        {repos.length === 0 && <div className="muted small side-box-empty">Nothing analyzed yet</div>}
      </div>
      {recent.length > 0 && <div className="side-section"><div className="side-title">Recently viewed</div><div className="side-list">{recent.map(row)}</div></div>}
      <div className="intro-card">
        <strong>{current ? 'Where you are' : 'Find your way in'}</strong>
        <p className="small">{hintFor(current ? diagramId ?? null : null)}</p>
      </div>
      <div className="side-spacer" />
      <div className="side-foot">
        <button className="side-row" onClick={onHelp}>Help and documentation</button>
        <button className="side-row" onClick={onPrefs}>Preferences</button>
      </div>
    </nav>
  );
}
