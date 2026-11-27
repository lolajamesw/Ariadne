import { useCallback, useMemo, useState } from 'react';
import { api, enc, post } from './api';
import type { AmendmentSummary, Draft, EditMode, Op, PlanSummary } from './types';

export type Session = {
  mode: EditMode; planId: string | null; name: string;
  ops: Op[]; redo: Op[]; baseline: number;   // baseline = ops that were already saved (a plan being re-opened); undo stops there
  scope: string[];                            // diagrams this draft covers (spec: a draft is scoped to one diagram until expanded)
};
export type EditApi = ReturnType<typeof useEditSession>;

export const newId = () => 'new:' + Math.random().toString(16).slice(2, 10);

/** The unsaved edit session. It lives above RepoView because RepoView remounts on every diagram change. */
export function useEditSession(owner: string | null, repo: string | null) {
  const [session, setSession] = useState<Session | null>(null);
  const [version, setVersion] = useState(0);            // bumps on every change; RepoView re-renders the diagram when it moves
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [amendments, setAmendments] = useState<AmendmentSummary[]>([]);
  const base = owner && repo ? `/repos/${enc(owner)}/${enc(repo)}` : null;

  const set = useCallback((f: (s: Session) => Session) => { setSession((s) => (s ? f(s) : s)); setVersion((v) => v + 1); }, []);

  const reload = useCallback(async () => {
    if (!base) { setPlans([]); setAmendments([]); return; }
    const [p, a] = await Promise.all([api<PlanSummary[]>(`${base}/plans`), api<AmendmentSummary[]>(`${base}/amendments`)]);
    setPlans(p); setAmendments(a); setVersion((v) => v + 1);
  }, [base]);

  return useMemo(() => {
    const dirty = !!session && session.ops.length > session.baseline;
    return {
      session, version, plans, amendments, dirty, reload,
      canUndo: !!session && session.ops.length > session.baseline,
      canRedo: !!session && session.redo.length > 0,
      draft: (session ? { mode: session.mode, planId: session.planId, ops: session.ops } : null) as Draft | null,
      start: (mode: EditMode, diagramId: string, plan?: { id: string; name: string; ops: Op[] }) => {
        setSession({ mode, planId: plan?.id ?? null, name: plan?.name ?? '', ops: plan?.ops ?? [], redo: [], baseline: plan?.ops.length ?? 0, scope: [diagramId] });
        setVersion((v) => v + 1);
      },
      push: (...ops: Op[]) => set((s) => ({ ...s, ops: [...s.ops, ...ops], redo: [], scope: Array.from(new Set([...s.scope, ...ops.map((o) => o.diagram)])) })),
      undo: () => set((s) => (s.ops.length > s.baseline ? { ...s, ops: s.ops.slice(0, -1), redo: [...s.redo, s.ops[s.ops.length - 1]] } : s)),
      redo: () => set((s) => (s.redo.length ? { ...s, ops: [...s.ops, s.redo[s.redo.length - 1]], redo: s.redo.slice(0, -1) } : s)),
      expandScope: (diagramId: string) => set((s) => ({ ...s, scope: Array.from(new Set([...s.scope, diagramId])) })),
      rescope: (diagramId: string) => set((s) => ({ ...s, scope: [diagramId] })),      // nothing edited yet: the draft just follows you
      discard: () => { setSession(null); setVersion((v) => v + 1); },
      /** Save the draft: a new amendment (shared base) or the plan's operations. Ends the session. */
      save: async (name?: string) => {
        if (!session || !base) return;
        if (session.mode === 'amendment') await post(`${base}/amendments`, { name: name ?? '', ops: session.ops });
        else await api(`${base}/plans/${enc(session.planId!)}`, { method: 'PUT', body: JSON.stringify({ ops: session.ops }) });
        setSession(null);
        await reload();
      },
      createPlan: async (name: string) => post<PlanSummary>(`${base}/plans`, { name }),
    };
  }, [session, version, plans, amendments, base, reload, set]);
}
