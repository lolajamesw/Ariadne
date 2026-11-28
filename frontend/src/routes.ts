import { enc } from './api';

/** Deep links (spec section 11): #/repo/<owner>/<repo>/<diagram>[?node=<element>&view=<current|plan:id|diff:id>] */
export type Route = { owner: string; repo: string; diagramId: string; node?: string; view?: string } | null;

export function parseHashStr(h: string): Route {
  const q = h.indexOf('?');
  const path = q >= 0 ? h.slice(0, q) : h;
  const m = path.match(/^#\/repo\/([^/]+)\/([^/]+)\/(.+)$/);
  if (!m) return null;
  const params = new URLSearchParams(q >= 0 ? h.slice(q + 1) : '');
  return { owner: decodeURIComponent(m[1]), repo: decodeURIComponent(m[2]), diagramId: decodeURIComponent(m[3]),
           node: params.get('node') ?? undefined, view: params.get('view') ?? undefined };
}

export function hashFor(owner: string, repo: string, diagramId: string, opts: { node?: string | null; view?: string } = {}): string {
  const params: string[] = [];
  if (opts.node) params.push(`node=${enc(opts.node)}`);
  if (opts.view && opts.view !== 'current') params.push(`view=${enc(opts.view)}`);
  return `#/repo/${enc(owner)}/${enc(repo)}/${enc(diagramId)}${params.length ? '?' + params.join('&') : ''}`;
}
