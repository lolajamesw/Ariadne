import type { Badge, Mark } from '../types';
import { ICON_PATHS, iconFor } from './icons';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';

type T = { x: number; y: number; k: number };
export type CanvasHandle = { fit: () => void; zoomBy: (factor: number) => void };
export type NodeAction = { label: string; run: () => void };

type Props = {
  svg: string;
  idMap: Record<string, string>;          // mermaid id -> stable id (from the API)
  selectedId: string | null;
  highlightId: string | null;
  nodeClasses: Record<string, string[]>;  // stable id -> overlay styles (edge, unresolved, focus); never part of exported Mermaid
  focusNonce: number;                     // bump to center on highlightId
  fitKey: string;                         // refit when this changes (diagram switch / reset view)
  onSelect: (id: string | null) => void;
  onOpen: (id: string) => void;           // double-click
  actionsFor: (id: string) => NodeAction[];
  badges: Record<string, Badge>;          // comment badges (own + rolled up from lower levels), by stable id
  marks: Record<string, Mark>;            // user tags and note markers, by stable id
  diagramComment: Badge | null;           // the small detached node for diagram-level comments (null = no thread yet)
  onBadge: (id: string) => void;          // click a badge: open that node's comments
  onDiagramComment: () => void;
  kinds: Record<string, { type: string; tags: string[]; role?: string | null }>;   // node type and role tags by stable id (drives the icons)
  groupInfo: Record<string, { label: string; count: number; open: boolean }>;
  multi: string[];                 // shift-selected nodes
  fade: string[];                  // nodes drawn faded (not linked to the selection)
  isolated: string[];              // unconnected nodes, re-packed into a grid after rendering
  onMulti: (id: string) => void;   // bundles: collapsed (a node) or expanded (a frame)
};

const MIN_K = 0.1, MAX_K = 4;
const NODE_SEL = 'g.node, g.cluster';
const PAD = 18;
const STRIP = 64;                          // room above the graph for the diagram-comment node
const SVGNS = 'http://www.w3.org/2000/svg';
/** Mermaid puts unconnected nodes in one long row. Re-pack them into a roughly square grid (below the connected part, if any). */
function packIsolated(root: SVGSVGElement, ids: Set<string>, stableIdOf: (el: Element) => string | null) {
  try {
    const all = Array.from(root.querySelectorAll(NODE_SEL)) as SVGGraphicsElement[];
    const nodes = all.filter((n) => { const id = stableIdOf(n); return !!id && ids.has(id); });
    if (nodes.length < 4) return;
    const boxes = nodes.map((n) => n.getBBox());
    const gap = 28;
    const cw = Math.max(...boxes.map((b) => b.width)) + gap, ch = Math.max(...boxes.map((b) => b.height)) + gap;
    const hasOthers = all.length > nodes.length;
    nodes.forEach((n) => { n.style.display = 'none'; });
    const rest = hasOthers ? root.getBBox() : null;
    nodes.forEach((n) => { n.style.display = ''; });
    const cols = Math.max(2, Math.ceil(Math.sqrt((nodes.length * ch) / cw)));
    const ox = rest ? rest.x : 0, oy = rest ? rest.y + rest.height + 60 : 0;
    nodes.forEach((n, i) => {
      const b = boxes[i];
      const x = ox + (i % cols) * cw + (cw - gap - b.width) / 2, y = oy + Math.floor(i / cols) * ch + (ch - gap - b.height) / 2;
      n.setAttribute('transform', `translate(${x - b.x},${y - b.y})`);
    });
    const bb = root.getBBox();
    root.setAttribute('viewBox', `${bb.x - 20} ${bb.y - 20} ${bb.width + 40} ${bb.height + 40}`);
  } catch { /* leave Mermaid's own layout */ }
}
function mk(tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
}

const Canvas = forwardRef<CanvasHandle, Props>(function Canvas(props, ref) {
  const { svg, idMap, selectedId, highlightId, nodeClasses, focusNonce, fitKey, onSelect, onOpen, actionsFor, badges, marks, diagramComment, onBadge, onDiagramComment, kinds, groupInfo, multi, fade, isolated, onMulti } = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [t, setT] = useState<T>({ x: 0, y: 0, k: 1 });
  const tRef = useRef(t);
  tRef.current = t;
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [view, setView] = useState({ w: 0, h: 0 });
  const lastFit = useRef<string | null>(null);
  const drag = useRef<{ sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);
  const isolatedRef = useRef<string[]>([]); isolatedRef.current = isolated;
  const [domVersion, setDomVersion] = useState(0);     // bumped after each SVG injection so overlays redraw on the new DOM
  const [miniSvg, setMiniSvg] = useState('');
  const strip = !!diagramComment;
  const prevInj = useRef<{ svg: string; strip: boolean } | null>(null);
  const [hover, setHover] = useState<{ id: string; left: number; top: number } | null>(null);
  const hideTimer = useRef<number | undefined>(undefined);

  const keys = useRef<string[]>([]);
  keys.current = Object.keys(idMap).sort((a, b) => b.length - a.length);

  const stableIdOf = useCallback((el: Element | null): string | null => {
    const node = el?.closest(NODE_SEL);
    if (!node) return null;
    const id = node.getAttribute('id') || '';
    for (const k of keys.current) if (id.includes(k)) return idMap[k];
    return null;
  }, [idMap]);

  // ---- inject svg, measure natural size ----
  useLayoutEffect(() => {
    const host = contentRef.current;
    if (!host) return;
    host.innerHTML = svg;
    const el = host.querySelector('svg');
    if (!el) { setSize(null); return; }
    if (isolatedRef.current.length) packIsolated(el, new Set(isolatedRef.current), stableIdOf);
    const vb = el.viewBox?.baseVal;
    let w = vb && vb.width ? vb.width : el.getBoundingClientRect().width;
    let h = vb && vb.height ? vb.height : el.getBoundingClientRect().height;
    if (vb && vb.width) {   // breathing room all round (type icons sit on node corners and were clipped at the border), plus the comment strip
      const top = PAD + (strip ? STRIP : 0);
      el.setAttribute('viewBox', `${vb.x - PAD} ${vb.y - top} ${vb.width + 2 * PAD} ${vb.height + top + PAD}`);
      w += 2 * PAD; h += top + PAD;
    }
    el.setAttribute('width', String(w));
    el.setAttribute('height', String(h));
    el.style.maxWidth = 'none';
    setSize({ w, h });
    // The thumbnail is a second copy of the SVG: give it its own id prefix so its <style>, markers and gradients keep working
    // without clashing with the live canvas (stripping ids made the nodes black and the arrowheads vanish).
    const rootId = el.getAttribute('id');
    setMiniSvg(rootId ? host.innerHTML.split(rootId).join('mm-' + rootId) : host.innerHTML);
    const prev = prevInj.current;
    if (prev && prev.svg === svg && prev.strip !== strip) {         // same diagram, strip appeared/vanished: keep the graph still
      setT((p) => ({ ...p, y: p.y + (strip ? -STRIP : STRIP) * p.k }));
    }
    prevInj.current = { svg, strip };
    setDomVersion((n) => n + 1);
  }, [svg, strip]);

  const measure = () => {
    const r = wrapRef.current?.getBoundingClientRect();
    if (r) setView({ w: r.width, h: r.height });
    return r;
  };
  useEffect(() => {
    measure();
    const ro = new ResizeObserver(() => measure());
    if (wrapRef.current) ro.observe(wrapRef.current);
    return () => ro.disconnect();
  }, []);

  const fit = useCallback(() => {
    const r = wrapRef.current?.getBoundingClientRect();
    if (!r || !size) return;
    const k = Math.max(MIN_K, Math.min((r.width - 80) / size.w, (r.height - 80) / size.h, 1.25));
    setT({ k, x: (r.width - size.w * k) / 2, y: (r.height - size.h * k) / 2 });
  }, [size]);

  useEffect(() => {
    if (size && lastFit.current !== fitKey) { lastFit.current = fitKey; fit(); }
  }, [size, fitKey, fit]);

  const zoomAt = useCallback((factor: number, px?: number, py?: number) => {
    const r = wrapRef.current?.getBoundingClientRect();
    if (!r) return;
    const cx = px ?? r.width / 2, cy = py ?? r.height / 2;
    setT(({ x, y, k }) => {
      const nk = Math.max(MIN_K, Math.min(MAX_K, k * factor));
      const f = nk / k;
      return { k: nk, x: cx - (cx - x) * f, y: cy - (cy - y) * f };
    });
  }, []);

  useImperativeHandle(ref, () => ({ fit, zoomBy: (f: number) => zoomAt(f) }), [fit, zoomAt]);

  // ---- wheel zooms around the cursor; Shift + wheel or sideways scroll pans ----
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setHover(null);
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {   // sideways scroll (or Shift + wheel) pans; the wheel itself zooms
        setT((p) => ({ ...p, x: p.x - (e.deltaX || e.deltaY), y: p.y }));
      } else {
        const r = el.getBoundingClientRect();
        zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0025)), e.clientX - r.left, e.clientY - r.top);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  // ---- selection / highlight classes on the SVG ----
  useEffect(() => {
    const host = contentRef.current;
    if (!host) return;
    host.querySelectorAll(NODE_SEL).forEach((n) => {
      const sid = stableIdOf(n);
      n.classList.toggle('ar-selected', !!sid && (sid === selectedId || multi.includes(sid)));
      n.classList.toggle('ar-faded', !!sid && fade.includes(sid));
      n.classList.toggle('ar-highlight', !!sid && sid === highlightId);
      for (const c of ['edge', 'unresolved', 'focus', 'plan-added', 'plan-changed', 'diff-added', 'diff-removed', 'diff-changed', 'custom', 'group', 'empty']) n.classList.toggle('ar-' + c, !!sid && !!nodeClasses[sid]?.includes(c));
    });
  }, [svg, selectedId, highlightId, nodeClasses, stableIdOf, multi, fade]);

  // ---- comment badges, tag pills, note markers, diagram-comment node (drawn over the SVG, never part of the Mermaid text) ----
  useEffect(() => {
    const host = contentRef.current;
    const root = host?.querySelector('svg');
    if (!host || !root) return;
    host.querySelectorAll('.ar-overlay').forEach((e) => e.remove());
    const label = (b: Badge) => (b.open ? String(b.open) : '✓');
    host.querySelectorAll(NODE_SEL).forEach((n) => {
      const sid = stableIdOf(n);
      const b = sid ? badges[sid] : undefined, m = sid ? marks[sid] : undefined;
      if (!sid) return;
      let bb: DOMRect;
      try { bb = (n as unknown as SVGGraphicsElement).getBBox(); } catch { return; }
      const grp = groupInfo[sid], kind = kinds[sid];
      if (grp && !grp.open) {        // a collapsed bundle is drawn as a stack: two offset cards behind the node
        const stack = mk('g', { class: 'ar-overlay ar-stack' });
        for (const off of [10, 5]) stack.appendChild(mk('rect', { x: bb.x + off, y: bb.y + off, width: bb.width, height: bb.height, rx: 10 }));
        n.insertBefore(stack, n.firstChild);
      }
      const g = mk('g', { class: 'ar-overlay' });
      n.appendChild(g);   // attach first: text width can only be measured once the element is in the DOM
      const icon = (key: string, title: string, cx: number, cy: number, r = 11) => {
        const ic = mk('g', { class: 'ar-icon', transform: `translate(${cx},${cy})` });
        ic.appendChild(mk('title', {}, title));
        ic.appendChild(mk('circle', { r }));
        const inner = mk('g', { transform: `translate(${-8 * r / 13.5},${-8 * r / 13.5}) scale(${r / 13.5})` });
        if (key === 'function') inner.appendChild(mk('text', { x: 8, y: 9 }, 'ƒ'));
        else inner.appendChild(mk('path', { d: ICON_PATHS[key] ?? ICON_PATHS.component }));
        ic.appendChild(inner);
        g.appendChild(ic);
      };
      if (grp) {
        const tip = `Bundle of ${grp.count} items, grouped to keep this diagram readable. ${grp.open ? 'Collapse it from the node menu or the inspector.' : 'Expand it to see what is inside.'}`;
        if (grp.open) {   // the expanded frame gets a header: stack icon plus a readable title (the native title is hidden in CSS)
          icon('group', tip, bb.x + 16, bb.y + 16, 10);
          const title = mk('text', { class: 'ar-frame-title', x: bb.x + 32, y: bb.y + 16.5 }, `${grp.label}`);
          title.appendChild(mk('title', {}, tip));
          g.appendChild(title);
        } else icon('group', tip, bb.x + 2, bb.y + 2);
      } else if (kind && kind.type !== 'step') {   // flowchart shapes already say what a step is
        const ic = iconFor(kind.type, kind.tags, kind.role);
        icon(ic.key, ic.label, bb.x + 2, bb.y + 2);
      }
      if (b && (b.open || b.resolved)) {
        const bk = b.open ? (b.own ? 'own' : 'sub') : 'done';
        const c = mk('g', { class: `ar-badge ar-badge-${bk}`, transform: `translate(${bb.x + bb.width},${bb.y})` });
        c.appendChild(mk('title', {}, b.open ? `${b.open} open comment thread${b.open > 1 ? 's' : ''}${b.own ? '' : ' (in this element or below it)'}` : `${b.resolved} resolved thread${b.resolved > 1 ? 's' : ''}`));
        c.appendChild(mk('circle', { r: 10 }));
        c.appendChild(mk('text', { y: 0.5 }, label(b)));
        g.appendChild(c);
      }
      if (m?.tags.length) {
        const first = m.tags[0].length > 14 ? m.tags[0].slice(0, 13) + '…' : m.tags[0];
        const pill = mk('g', { class: 'ar-pill', transform: `translate(${bb.x + 4},${bb.y + bb.height - 2})` });
        const r = mk('rect', { height: 16, rx: 8, y: -8 });
        const t = mk('text', { x: 7, y: 0.5 }, first + (m.tags.length > 1 ? ` +${m.tags.length - 1}` : ''));
        pill.appendChild(r); pill.appendChild(t); pill.appendChild(mk('title', {}, m.tags.join(', ')));
        g.appendChild(pill);
        r.setAttribute('width', String(Math.max(20, (t as unknown as SVGTextElement).getComputedTextLength?.() ?? first.length * 6) + 14));
      }
      if (m?.note) {
        const nm = mk('g', { class: 'ar-note', transform: `translate(${bb.x + bb.width - 4},${bb.y + bb.height - 2})` });
        nm.appendChild(mk('circle', { r: 8 })); nm.appendChild(mk('text', { y: 0.5 }, '✎'));
        nm.appendChild(mk('title', {}, 'Has a note'));
        g.appendChild(nm);
      }
    });
    if (diagramComment && (diagramComment.open || diagramComment.resolved)) {
      const vb = root.viewBox.baseVal;
      const g = mk('g', { class: `ar-overlay ar-dc${diagramComment.open ? '' : ' done'}`, transform: `translate(${vb.x + 16},${vb.y + 14})` });
      g.appendChild(mk('rect', { width: 230, height: 34, rx: 8 }));
      g.appendChild(mk('text', { x: 115, y: 17.5 }, diagramComment.open
        ? `💬 ${diagramComment.open} open diagram comment${diagramComment.open > 1 ? 's' : ''}` : `💬 ${diagramComment.resolved} resolved diagram comment${diagramComment.resolved > 1 ? 's' : ''}`));
      g.appendChild(mk('title', {}, 'Comments on this whole diagram'));
      root.appendChild(g);
    }
  }, [svg, domVersion, badges, marks, diagramComment, kinds, groupInfo, stableIdOf]);

  // ---- center on highlighted node ----
  useEffect(() => {
    if (!highlightId || !focusNonce) return;
    const host = contentRef.current, wrap = wrapRef.current;
    if (!host || !wrap) return;
    const el = Array.from(host.querySelectorAll(NODE_SEL)).find((n) => stableIdOf(n) === highlightId);
    if (!el) return;
    const nr = el.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
    const cx = nr.left + nr.width / 2 - wr.left, cy = nr.top + nr.height / 2 - wr.top;
    setT((p) => ({ ...p, x: p.x + wr.width / 2 - cx, y: p.y + wr.height / 2 - cy }));
  }, [focusNonce, highlightId, svg, stableIdOf]);

  // ---- pointer: drag to pan, click to select, double-click to open ----
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    // No pointer capture yet: capturing on press would retarget click and double-click away from the node under the cursor.
    drag.current = { sx: e.clientX, sy: e.clientY, ox: tRef.current.x, oy: tRef.current.y, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (!d.moved && Math.hypot(dx, dy) > 4) {
      d.moved = true; setHover(null);
      try { wrapRef.current?.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    }
    if (d.moved) setT((p) => ({ ...p, x: d.ox + dx, y: d.oy + dy }));
  };
  const onPointerUp = () => { window.setTimeout(() => { drag.current = null; }, 0); };

  const onClick = (e: React.MouseEvent) => {
    if (drag.current?.moved) return;
    const el = e.target as Element;
    if (el.closest('.ar-dc')) { onDiagramComment(); return; }
    const sid = stableIdOf(el);
    if (sid && e.shiftKey) { onMulti(sid); return; }   // Shift-click builds a multi-selection
    onSelect(sid);
    if (sid && el.closest('.ar-badge')) onBadge(sid);
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as Element).closest('.ar-overlay')) return;
    const id = stableIdOf(e.target as Element);
    if (id) onOpen(id);
  };

  // ---- hover action bar (Details / Dive in) ----
  const scheduleHide = () => {
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setHover(null), 450);
  };
  const onMouseOver = (e: React.MouseEvent) => {
    if (drag.current?.moved) return;
    // moving over the action bar itself must never start the hide timer (mouseover bubbles up from its buttons)
    if ((e.target as Element).closest('.hover-actions')) { window.clearTimeout(hideTimer.current); return; }
    const node = (e.target as Element).closest(NODE_SEL);
    const id = node ? stableIdOf(node) : null;
    if (!node || !id || actionsFor(id).length === 0) { scheduleHide(); return; }
    window.clearTimeout(hideTimer.current);
    const nr = node.getBoundingClientRect(), wr = wrapRef.current!.getBoundingClientRect();
    const above = nr.top - wr.top >= 34;        // the bar touches the node (no gap to cross); below it when there is no room above
    setHover({ id, left: Math.max(120, nr.right - wr.left), top: above ? nr.top - wr.top - 30 : nr.bottom - wr.top + 2 });
  };

  // ---- minimap ----
  const MM_W = 170, MM_H = 110;
  const mmScale = size ? Math.min(MM_W / size.w, MM_H / size.h) : 1;
  const centerFromMinimap = (e: React.PointerEvent) => {
    if (!size) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const u = (e.clientX - r.left) / mmScale, v = (e.clientY - r.top) / mmScale;
    setT((p) => ({ ...p, x: view.w / 2 - u * p.k, y: view.h / 2 - v * p.k }));
  };
  const mmSvg = miniSvg;

  return (
    <div className="canvas" ref={wrapRef} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
         onPointerUp={onPointerUp} onClick={onClick} onDoubleClick={onDoubleClick}
         onMouseOver={onMouseOver} onMouseLeave={scheduleHide}>
      <div className="canvas-content" ref={contentRef}
           style={{ transform: `translate(${t.x}px, ${t.y}px) scale(${t.k})` }} />
      {hover && (
        <div className="hover-actions" style={{ left: hover.left, top: hover.top, transform: 'translateX(-100%)' }}
             onMouseEnter={() => window.clearTimeout(hideTimer.current)} onMouseLeave={scheduleHide}
             onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
          {actionsFor(hover.id).map((a) => (
            <button key={a.label} onClick={() => { setHover(null); a.run(); }}>{a.label}</button>
          ))}
        </div>
      )}
      <div className="zoom-controls" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        <button title="Zoom in" onClick={() => zoomAt(1.25)}>+</button>
        <span>{Math.round(t.k * 100)}%</span>
        <button title="Zoom out" onClick={() => zoomAt(0.8)}>−</button>
        <button title="Fit to screen" onClick={fit}>Fit</button>
      </div>
      {size && (
        <div className="minimap" style={{ width: size.w * mmScale, height: size.h * mmScale }}
             onPointerDown={(e) => { e.stopPropagation(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); centerFromMinimap(e); }}
             onPointerMove={(e) => { if (e.buttons === 1) centerFromMinimap(e); }}
             onClick={(e) => e.stopPropagation()}>
          <div className="minimap-svg" dangerouslySetInnerHTML={{ __html: mmSvg }} />
          <div className="minimap-view" style={{
            left: (-t.x / t.k) * mmScale, top: (-t.y / t.k) * mmScale,
            width: (view.w / t.k) * mmScale, height: (view.h / t.k) * mmScale }} />
        </div>
      )}
    </div>
  );
});

export default Canvas;
