import mermaid from 'mermaid';

let counter = 0;
let currentTheme: string | null = null;
let queue: Promise<unknown> = Promise.resolve();

function configure(theme: 'light' | 'dark') {
  if (currentTheme === theme) return;
  currentTheme = theme;
  const dark = theme === 'dark';
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',             // repo-derived labels are untrusted: keep Mermaid's sanitizer on
    maxTextSize: 5_000_000,              // spec section 3: raise limits well above the defaults
    maxEdges: 5000,
    theme: 'base',
    themeVariables: dark
      ? { background: '#28282b', primaryColor: '#323236', primaryTextColor: '#ece6dc', primaryBorderColor: '#7a756f',
          lineColor: '#bfae9f', secondaryColor: '#2c2c30', tertiaryColor: '#1d1d1f', clusterBkg: '#242427', clusterBorder: '#5c5853',
          edgeLabelBackground: '#28282b', fontFamily: 'Inter, system-ui, sans-serif' }
      : { background: '#fcf7ee', primaryColor: '#fbf6ea', primaryTextColor: '#2d2320', primaryBorderColor: '#b49a76',
          lineColor: '#8a5a4a', secondaryColor: '#f0e6d2', tertiaryColor: '#e8dcc6', clusterBkg: '#f2ece1', clusterBorder: '#c7b48f',
          edgeLabelBackground: '#f6efe1', fontFamily: 'Inter, system-ui, sans-serif' },
    themeCSS: '.node rect, .cluster rect, .classGroup rect { rx: 10px; ry: 10px; } .edgeLabel p, .edgeLabel span.edgeLabel, .edgeLabel .label span { padding: 3px 12px; border-radius: 999px; }',   // rounded corners, also in exported SVG/PNG
    flowchart: { htmlLabels: true, curve: 'basis', nodeSpacing: 36, rankSpacing: 54, padding: 14, useMaxWidth: false },
    class: { useMaxWidth: false },
  });
}

/** Mermaid's renderer is not re-entrant, so renders are serialized. */
export function renderMermaid(text: string, theme: 'light' | 'dark'): Promise<string> {
  const run = async () => {
    configure(theme);
    const { svg } = await mermaid.render(`ariadne-${++counter}`, text);
    return svg;
  };
  const p = queue.then(run, run);
  queue = p.catch(() => undefined);
  return p;
}
