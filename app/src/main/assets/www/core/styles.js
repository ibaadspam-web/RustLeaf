import { rpc } from './bridge.js';

const LAYER_ORDER = { base: 10, theme: 20, layout: 30, ext: 40, override: 50 };

export const BASE_TOKENS = {
  '--rl-bg': '#ffffff',
  '--rl-surface': '#f5f5f5',
  '--rl-surface-2': '#ebebeb',
  '--rl-fg': '#141414',
  '--rl-muted': '#666666',
  '--rl-border': '#dcdcdc',
  '--rl-accent': '#141414',
  '--rl-accent-fg': '#ffffff',
  '--rl-danger': '#c62828',
  '--rl-font-ui': 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  '--rl-font-reader': 'Georgia, "Times New Roman", serif',
  '--rl-font-mono': 'ui-monospace, SFMono-Regular, Menlo, monospace',
  '--rl-text-size': '18px',
  '--rl-line-height': '1.6',
  '--rl-measure': '680px',
  '--rl-pad-x': '20px',
  '--rl-pad-y': '16px',
  '--rl-radius': '10px',
  '--rl-shadow': '0 2px 12px rgba(0, 0, 0, 0.08)',
  '--rl-bar-height': '52px',
};

export const BUILTIN_PRESETS = {
  light: {
    id: 'light',
    label: 'Light',
    tokens: {
      '--rl-bg': '#ffffff',
      '--rl-surface': '#f5f5f5',
      '--rl-surface-2': '#ebebeb',
      '--rl-fg': '#141414',
      '--rl-muted': '#666666',
      '--rl-border': '#dcdcdc',
      '--rl-accent': '#141414',
      '--rl-accent-fg': '#ffffff',
    },
  },
  dark: {
    id: 'dark',
    label: 'Dark',
    tokens: {
      '--rl-bg': '#111111',
      '--rl-surface': '#1b1b1b',
      '--rl-surface-2': '#262626',
      '--rl-fg': '#ededed',
      '--rl-muted': '#9e9e9e',
      '--rl-border': '#2e2e2e',
      '--rl-accent': '#ededed',
      '--rl-accent-fg': '#111111',
    },
  },
  sepia: {
    id: 'sepia',
    label: 'Sepia',
    tokens: {
      '--rl-bg': '#f4ecd8',
      '--rl-surface': '#ebe0c6',
      '--rl-surface-2': '#dfd1b1',
      '--rl-fg': '#3b2f21',
      '--rl-muted': '#72604b',
      '--rl-border': '#d2c2a3',
      '--rl-accent': '#5a3e28',
      '--rl-accent-fg': '#f9f4e8',
    },
  },
};

function isColorLight(hex) {
  if (!hex || typeof hex !== 'string') return true;
  const clean = hex.trim().replace('#', '');
  if (clean.length !== 6 && clean.length !== 3) return true;
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luma > 140;
}

export class StyleManager {
  constructor(hooks) {
    this.hooks = hooks;
    this._tokenLayers = [];
    this._styleTags = [];
    this._presets = new Map(Object.entries(BUILTIN_PRESETS));
    this._currentTokens = { ...BASE_TOKENS };
    this._seq = 1;
    this._fonts = new Set();
  }

  injectCss(cssText, opts = {}) {
    const layer = opts.layer || 'ext';
    const id = opts.id || `rl-style-${this._seq++}`;
    const order = LAYER_ORDER[layer] ?? 40;
    const style = document.createElement('style');
    style.dataset.rlLayer = layer;
    style.dataset.rlStyleId = id;
    style.dataset.rlOrder = String(order);
    if (opts.extId) style.dataset.rlExt = opts.extId;
    style.textContent = cssText;

    // Insert preserving layer ordering
    const existing = [...document.head.querySelectorAll('style[data-rl-order]')];
    const before = existing.find((el) => Number(el.dataset.rlOrder) > order);
    if (before) {
      document.head.insertBefore(style, before);
    } else {
      document.head.appendChild(style);
    }
    this._styleTags.push(style);
    return () => {
      style.remove();
      const idx = this._styleTags.indexOf(style);
      if (idx >= 0) this._styleTags.splice(idx, 1);
    };
  }

  setTokens(partialTokenMap, opts = {}) {
    const entry = {
      id: this._seq++,
      priority: typeof opts.priority === 'number' ? opts.priority : 100,
      extId: opts.extId || 'core',
      tokens: { ...partialTokenMap },
    };
    this._tokenLayers.push(entry);
    this._tokenLayers.sort((a, b) => a.priority - b.priority || a.id - b.id);
    this.recomputeTokens();
    return () => {
      const idx = this._tokenLayers.indexOf(entry);
      if (idx >= 0) this._tokenLayers.splice(idx, 1);
      this.recomputeTokens();
    };
  }

  async recomputeTokens() {
    let merged = { ...BASE_TOKENS };
    for (const layer of this._tokenLayers) {
      Object.assign(merged, layer.tokens);
    }
    merged = await this.hooks.filter('theme:transformTokens', merged);
    this._currentTokens = merged;
    const rootStyle = document.documentElement.style;
    for (const [k, v] of Object.entries(merged)) {
      if (v !== undefined && v !== null) {
        rootStyle.setProperty(k, String(v));
      }
    }
    await this.syncSystemBars();
    await this.hooks.emit('theme:changed', { tokens: { ...merged } });
  }

  async syncSystemBars(override = null) {
    const bg = this._currentTokens['--rl-bg'] || '#ffffff';
    const light = isColorLight(bg);
    let spec = {
      statusColor: bg,
      navColor: bg,
      lightStatusIcons: light,
      lightNavIcons: light,
      ...(override || {}),
    };
    spec = await this.hooks.filter('systemBars:transform', spec);
    try {
      await rpc('system.setBars', spec);
    } catch (_) {
      // Ignore outside Android WebView
    }
  }

  getTokens() {
    return { ...this._currentTokens };
  }

  registerPreset(preset) {
    if (!preset || !preset.id) return () => {};
    this._presets.set(preset.id, preset);
    return () => this._presets.delete(preset.id);
  }

  listPresets() {
    return [...this._presets.values()];
  }

  async loadFont(familyName, urlOrPath) {
    const face = new FontFace(familyName, `url(${urlOrPath})`);
    await face.load();
    document.fonts.add(face);
    this._fonts.add(face);
    return () => {
      try { document.fonts.delete(face); } catch (_) {}
      this._fonts.delete(face);
    };
  }
}
