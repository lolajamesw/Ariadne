import { useEffect, useMemo, useState } from 'react';
import { api, enc, post } from './api';
import type { Annotations, Target } from './types';

export type AnnotationApi = ReturnType<typeof useAnnotations>;

/** Loads a repo's comments, notes and tags; every mutation returns the fresh set, which replaces local state.
 *  `plan` is null until edit mode (Part 5): comments written while a plan is active are stored against it. */
export function useAnnotations(owner: string, repo: string, plan: string | null, onChanged: () => void) {
  const [data, setData] = useState<Annotations | null>(null);
  const [error, setError] = useState('');
  const base = `/repos/${enc(owner)}/${enc(repo)}`;
  const q = plan ? `?plan=${enc(plan)}` : '';

  const load = () => api<Annotations>(`${base}/annotations${q}`);
  useEffect(() => {
    let live = true;
    setData(null);
    load().then((r) => live && setData(r)).catch(() => {});
    return () => { live = false; };
  }, [owner, repo, plan]);

  return useMemo(() => {
    const apply = async (p: Promise<Annotations>) => {
      try { setData(await p); setError(''); onChanged(); }
      catch (e) { setError((e as Error).message); throw e; }
    };
    const put = (path: string, body: unknown) => api<Annotations>(path, { method: 'PUT', body: JSON.stringify(body) });
    return {
      data, error, reload: () => load().then(setData).catch(() => {}),
      addThread: (target: Target, text: string) => apply(post<Annotations>(`${base}/comments`, { target, text, plan })),
      reply: (id: string, text: string) => apply(post<Annotations>(`${base}/comments/${id}/reply${q}`, { text })),
      setStatus: (id: string, status: 'open' | 'resolved') => apply(post<Annotations>(`${base}/comments/${id}/status${q}`, { status })),
      setNote: (eid: string, text: string) => apply(put(`${base}/notes/${enc(eid)}${q}`, { text })),
      setTags: (eid: string, tags: string[]) => apply(put(`${base}/tags/${enc(eid)}${q}`, { tags })),
    };
  }, [data, error, owner, repo, plan]);
}
