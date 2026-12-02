import { useCallback, useEffect, useRef, useState } from 'react';
import { api, enc } from './api';
import { useEditSession } from './edit';
import type { RepoMeta, SearchItem, Settings } from './types';
import Home from './components/Home';
import RepoView from './components/RepoView';
import Search from './components/Search';
import Sidebar from './components/Sidebar';
import SourceModal from './components/SourceModal';

import { hashFor, parseHashStr, Route } from './routes';

const parseHash = () => parseHashStr(location.hash);

export default function App() {
  const [route, setRoute] = useState<Route>(parseHash());
  const [repos, setRepos] = useState<RepoMeta[]>([]);
  const [settings, setSettings] = useState<Settings>({ nodeCeiling: 20, leaveDiagram: 'ask', theme: 'light' });
  const [focus, setFocus] = useState<{ id: string; nonce: number } | null>(null);
  const [ceilingVersion, setCeilingVersion] = useState(0);
  const [annotVersion, setAnnotVersion] = useState(0);   // bumped when comments/notes/tags change so search refetches
  const [currentDiagram, setCurrentDiagram] = useState<string | null>(null);
  const [modal, setModal] = useState<'help' | 'prefs' | null>(null);
  const [view, setView] = useState('current');                  // Current | plan:<id> | diff:<id>, kept while you move between diagrams
  const edit = useEditSession(route?.owner ?? null, route?.repo ?? null);
  const editRef = useRef(edit); editRef.current = edit;
  const [leave, setLeave] = useState<{ hash: string; diagram: string | null } | null>(null);
  const [remember, setRemember] = useState(false);
  const allowed = useRef(location.hash);                       // the hash we last navigated to on purpose

  const loadRepos = useCallback(() => api<RepoMeta[]>('/repos').then(setRepos).catch(() => {}), []);
  useEffect(() => { loadRepos(); api<Settings>('/settings').then(setSettings).catch(() => {}); }, []);
  // A new repo means a fresh edit context: no session, Current view, and its plans/amendments loaded.
  useEffect(() => { editRef.current.discard(); setView(parseHash()?.view ?? 'current'); editRef.current.reload().catch(() => {}); }, [route?.owner, route?.repo]);

  // ---- leaving a diagram with unsaved edits (spec section 7) ----
  // a link may carry a node to focus and a view (plan / diff) to show
  const applyRoute = () => {
    const r = parseHash();
    setRoute(r);
    if (r?.view) setView(r.view);
    if (r?.node) setFocus({ id: r.node, nonce: Date.now() });
  };
  useEffect(() => { const r = parseHash(); if (r?.node) setFocus({ id: r.node, nonce: Date.now() }); }, []);
  const commit = (hash: string) => { allowed.current = hash; if (location.hash !== hash) location.hash = hash; else applyRoute(); };
  const resolveLeave = async (choice: 'save' | 'expand' | 'discard', p: { hash: string; diagram: string | null }, remember = false) => {
    if (remember) saveSettings({ leaveDiagram: choice });
    if (choice === 'save') {
      try { await editRef.current.save(); } catch (e) { alert(`Could not save: ${(e as Error).message}`); return; }
    } else if (choice === 'expand' && p.diagram) editRef.current.expandScope(p.diagram);
    else editRef.current.discard();
    setLeave(null); commit(p.hash);
  };
  const request = (hash: string) => {
    const next = parseHashStr(hash), s = edit.session;
    const diagram = next && route && next.owner === route.owner && next.repo === route.repo ? next.diagramId : null;   // null = leaving the repo
    if (!s || !edit.dirty) {            // nothing to lose: the draft just follows you, or ends when you leave the repo
      if (s && diagram) edit.rescope(diagram); else if (s) edit.discard();
      return commit(hash);
    }
    if (diagram && s.scope.includes(diagram)) return commit(hash);
    const pref = settings.leaveDiagram;
    if (pref === 'ask' || (pref === 'expand' && !diagram)) { setRemember(false); setLeave({ hash, diagram }); return; }
    resolveLeave(pref as 'save' | 'expand' | 'discard', { hash, diagram });
  };
  const requestRef = useRef(request); requestRef.current = request;
  useEffect(() => {
    const h = () => {
      if (location.hash === allowed.current) { applyRoute(); return; }
      const target = location.hash;     // back/forward or a typed URL: put the old hash back, then ask like any other navigation
      history.replaceState(null, '', allowed.current || '#/');
      requestRef.current(target);
    };
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);
  useEffect(() => {   // Ctrl/⌘ + Z and Ctrl/⌘ + Y while editing (not while typing in a field)
    const k = (e: KeyboardEvent) => {
      if (!editRef.current.session || !(e.ctrlKey || e.metaKey)) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) { e.preventDefault(); editRef.current.undo(); }
      else if (key === 'y' || (key === 'z' && e.shiftKey)) { e.preventDefault(); editRef.current.redo(); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  useEffect(() => {
    if (!edit.dirty) return;
    const b = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', b);
    return () => window.removeEventListener('beforeunload', b);
  }, [edit.dirty]);
  useEffect(() => { document.documentElement.dataset.theme = settings.theme; }, [settings.theme]);

  const go = (owner: string, repo: string, diagramId = 'L0') => request(hashFor(owner, repo, diagramId));
  const home = () => request('#/');
  const saveSettings = async (patch: Partial<Settings>) => {
    const next = await api<Settings>('/settings', { method: 'PUT', body: JSON.stringify(patch) });
    setSettings(next);
    if (patch.nodeCeiling !== undefined) setCeilingVersion((v) => v + 1);
  };

  const pick = (item: SearchItem) => {
    if (!route) return;
    setFocus({ id: item.target, nonce: Date.now() });
    if (item.diagramId !== route.diagramId) go(route.owner, route.repo, item.diagramId);
  };

  const dark = settings.theme === 'dark';
  const current = route ? `${route.owner}/${route.repo}` : null;

  const srcRoute = location.hash.match(/^#\/source\/([^/?]+)\/([^/?]+)\?(.*)$/);   // the pop-out window
  if (srcRoute) {
    const q = new URLSearchParams(srcRoute[3]);
    return <div className="standalone"><SourceModal owner={decodeURIComponent(srcRoute[1])} repo={decodeURIComponent(srcRoute[2])} path={q.get('path') ?? ''}
      start={q.get('start') ? Number(q.get('start')) : undefined} end={q.get('end') ? Number(q.get('end')) : undefined} dark={settings.theme === 'dark'} onClose={() => window.close()} /></div>;
  }
  return (
    <div className="app">
      <Sidebar repos={repos} current={current} diagramId={route ? currentDiagram : null} onHome={home} onOpen={(r) => go(r.owner, r.repo)}
               onHelp={() => setModal('help')} onPrefs={() => setModal('prefs')}
               search={<Search repo={route} currentDiagramId={route ? currentDiagram : null} onPick={pick} annotVersion={annotVersion} />} />
      <main className="main">
        {route ? (
          <RepoView key={`${route.owner}/${route.repo}/${route.diagramId}`} owner={route.owner} repo={route.repo}
                    diagramId={route.diagramId} dark={dark} ceilingVersion={ceilingVersion} focus={focus}
                    onNavigate={(id) => { setFocus(null); go(route.owner, route.repo, id); }} onHome={home} onDiagram={setCurrentDiagram}
                    onAnnotationsChanged={() => setAnnotVersion((n) => n + 1)} view={view} setView={setView} edit={edit}
                    onModelChanged={() => { loadRepos(); setCeilingVersion((n) => n + 1); }} />
        ) : (
          <Home repos={repos} dark={dark} onChanged={loadRepos} onOpen={(r) => go(r.owner, r.repo)} />
        )}
      </main>

      {modal === 'prefs' && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal small-modal" onClick={(e) => e.stopPropagation()}>
            <h3>Preferences</h3>
            <label className="field">Node ceiling: <strong>{settings.nodeCeiling}</strong>
              <input type="range" min={5} max={50} value={settings.nodeCeiling}
                     onChange={(e) => setSettings({ ...settings, nodeCeiling: +e.target.value })}
                     onMouseUp={(e) => saveSettings({ nodeCeiling: +(e.target as HTMLInputElement).value })}
                     onKeyUp={(e) => saveSettings({ nodeCeiling: +(e.target as HTMLInputElement).value })}
                     onTouchEnd={(e) => saveSettings({ nodeCeiling: +(e.target as HTMLInputElement).value })} />
              <span className="muted small">Largest number of nodes a diagram shows before it splits into sub-components or collapses into groups. Applies to your view only.</span>
            </label>
            <label className="field">Theme
              <select value={settings.theme} onChange={(e) => saveSettings({ theme: e.target.value as Settings['theme'] })}>
                <option value="light">Light</option><option value="dark">Dark</option>
              </select>
            </label>
            <label className="field">When I leave a diagram with unsaved edits
              <select value={settings.leaveDiagram} onChange={(e) => saveSettings({ leaveDiagram: e.target.value as Settings['leaveDiagram'] })}>
                <option value="ask">Ask me each time</option><option value="save">Save the draft</option>
                <option value="expand">Keep editing in the other diagram</option><option value="discard">Discard the draft</option>
              </select>
            </label>
            <div className="row end"><button className="btn primary" onClick={() => setModal(null)}>Done</button></div>
          </div>
        </div>
      )}
      {leave && (
        <div className="modal-backdrop">
          <div className="modal small-modal">
            <h3>You have unsaved edits</h3>
            <p>{leave.diagram ? 'Moving to another diagram leaves the scope of this draft.' : 'Leaving this repository ends the edit session.'}</p>
            <div className="stack">
              <button className="btn primary" onClick={() => resolveLeave('save', leave, remember)}>Save the draft{leave.diagram ? ' and go' : ''}</button>
              {leave.diagram && <button className="btn" onClick={() => resolveLeave('expand', leave, remember)}>Keep editing: extend the draft to that diagram</button>}
              <button className="btn" onClick={() => resolveLeave('discard', leave, remember)}>Discard the draft</button>
              <button className="btn" onClick={() => setLeave(null)}>Stay here</button>
            </div>
            <label className="check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember my choice (change it later in Preferences)</label>
          </div>
        </div>
      )}
      {modal === 'help' && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal small-modal" onClick={(e) => e.stopPropagation()}>
            <h3>Help</h3>
            <ul className="help">
              <li><strong>Dive in:</strong> double-click a component, or use the hover button.</li>
              <li><strong>Move around:</strong> drag to pan, Ctrl/⌘ + scroll (or pinch) to zoom, Fit to recentre.</li>
              <li><strong>Groups:</strong> collapsed groups expand in place; use Collapse group to fold them back.</li>
              <li><strong>Search:</strong> Ctrl/⌘ K. Picking a result jumps to the deepest diagram showing it.</li>
              <li><strong>Source:</strong> files and classes open read-only code with an Open on GitHub link.</li>
              <li><strong>Breadcrumbs</strong> at the top are the way back up.</li>
              <li><strong>Edit diagram:</strong> an <em>amendment</em> corrects the diagram for everyone; a <em>plan</em> describes a future state and only shows when selected in View. Ctrl/⌘ Z and Y undo and redo.</li>
            </ul>
            <div className="row end"><button className="btn primary" onClick={() => setModal(null)}>Close</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
