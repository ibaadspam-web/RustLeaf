const PALETTES = [
  {
    name: 'Slate Amber',
    statusColor: '#0f172a',
    navColor: '#0f172a',
    lightStatusIcons: false,
    lightNavIcons: false,
    tokens: {
      '--rl-bg': '#0f172a',
      '--rl-surface': '#1e293b',
      '--rl-surface-2': '#334155',
      '--rl-fg': '#f8fafc',
      '--rl-muted': '#94a3b8',
      '--rl-border': '#334155',
      '--rl-accent': '#f59e0b',
      '--rl-accent-fg': '#0f172a',
      '--rl-radius': '12px',
    },
  },
  {
    name: 'Warm Paper',
    statusColor: '#f7f1e3',
    navColor: '#f7f1e3',
    lightStatusIcons: true,
    lightNavIcons: true,
    tokens: {
      '--rl-bg': '#f7f1e3',
      '--rl-surface': '#efe6d2',
      '--rl-surface-2': '#e4d8bd',
      '--rl-fg': '#2c221e',
      '--rl-muted': '#6f5e53',
      '--rl-border': '#d7c8ad',
      '--rl-accent': '#b45309',
      '--rl-accent-fg': '#fffbeb',
      '--rl-radius': '10px',
    },
  },
];

export async function activate(ctx) {
  let idx = 0;
  let disposeTokens = null;

  const applyPalette = () => {
    const p = PALETTES[idx];
    if (disposeTokens) disposeTokens();
    disposeTokens = ctx.styles.setTokens(p.tokens, { priority: 200 });
    ctx.system.setBars({
      statusColor: p.statusColor,
      navColor: p.navColor,
      lightStatusIcons: p.lightStatusIcons,
      lightNavIcons: p.lightNavIcons,
    });
  };

  applyPalette();
  ctx.disposables.add(() => {
    if (disposeTokens) disposeTokens();
  });

  ctx.slots.mount('top-bar-right', {
    id: 'live-theme-toggle',
    order: 50,
    render(el) {
      const btn = document.createElement('button');
      btn.className = 'rl-btn-ghost';
      btn.textContent = PALETTES[idx].name === 'Slate Amber' ? 'Amber' : 'Paper';
      btn.title = 'Cycle Live Theme palette';
      btn.onclick = () => {
        idx = (idx + 1) % PALETTES.length;
        applyPalette();
        btn.textContent = PALETTES[idx].name === 'Slate Amber' ? 'Amber' : 'Paper';
        ctx.ui.toast(`Theme: ${PALETTES[idx].name}`);
      };
      el.appendChild(btn);
    },
  });
}
