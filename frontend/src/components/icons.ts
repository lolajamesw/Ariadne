/** Small line icons drawn on a 16x16 grid. Used by the canvas overlay (inside SVG), so they are plain path data. */
export const ICON_PATHS: Record<string, string> = {
  component: 'M8 1.5 14 4.7v6.6L8 14.5 2 11.3V4.7z M2 4.7 8 8l6-3.3 M8 8v6.5',
  file: 'M4 1.5h5.5L13 5v9.5H4z M9.5 1.5V5H13',
  class: 'M2.5 2.5h11v11h-11z M2.5 6.5h11 M2.5 10h11',
  step: 'M5 3l6 5-6 5z',
  custom: 'M8 3v10 M3 8h10',
  group: 'M2.5 7.5h9v6h-9z M4.5 5h9v6.5 M6.5 2.5h9V8',
  // role icons for components (from their role tags)
  api: 'M6 2v3.5 M10 2v3.5 M4.5 5.5h7v2.5a3.5 3.5 0 0 1-7 0z M8 11.5v3',
  db: 'M3 4c0-1.1 2.2-2 5-2s5 .9 5 2-2.2 2-5 2-5-.9-5-2z M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4 M3 8c0 1.1 2.2 2 5 2s5-.9 5-2',
  frontend: 'M2 3h12v10H2z M2 6h12',
  auth: 'M4 7h8v6.5H4z M5.5 7V5a2.5 2.5 0 0 1 5 0v2',
  infra: 'M4.5 12a3 3 0 0 1-.4-5.9A4 4 0 0 1 11.7 5.3 3.4 3.4 0 0 1 11.5 12z',
  tests: 'M3 8.5l3.2 3.2L13 4.8',
  docs: 'M4 1.5h5.5L13 5v9.5H4z M9.5 1.5V5H13 M6 8h5 M6 10.5h5',
  cli: 'M2 3h12v10H2z M4.5 6l2 2-2 2 M8 10.5h3',
  backend: 'M2.5 3h11v4h-11z M2.5 9h11v4h-11z M5 5h.01 M5 11h.01',
  error: 'M8 2 14.5 13.5h-13z M8 6.5v3.5 M8 12h.01',
  model: 'M2.5 3h11v10h-11z M2.5 6.5h11 M6.5 6.5V13',
  ui: 'M2.5 2.5h11v7.5h-11z M5 13.5h6 M8 10v3.5',
  shared: 'M6 2h4v3a1.5 1.5 0 1 1 0 3v1h3.5v4h-11V9H6V8a1.5 1.5 0 1 1 0-3z',
};
export const ROLE_ORDER = ['api', 'db', 'auth', 'frontend', 'infra', 'tests', 'docs', 'cli', 'backend', 'shared'];

export function iconFor(type: string, tags: string[] = [], role?: string | null): { key: string; label: string } {
  if (type === 'class' && role) return { key: role, label: { error: 'Error definition', model: 'Data model', ui: 'UI component' }[role] ?? 'Class' };
  if (type === 'component') {
    const role = ROLE_ORDER.find((r) => tags.includes(r));
    return role ? { key: role, label: `Component (${role})` } : { key: 'component', label: 'Component' };
  }
  const labels: Record<string, string> = { file: 'File', class: 'Class', step: 'Flowchart step', custom: 'Added node', function: 'Function' };
  return { key: type, label: labels[type] ?? type };
}
