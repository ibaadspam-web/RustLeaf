export class RouteRegistry {
  constructor(hooks, slots) {
    this.hooks = hooks;
    this.slots = slots;
    this._handlers = new Map(); // pattern -> [{ id, priority, extId, render }]
    this._seq = 1;
    this._history = [];
    this._current = { path: '/', name: 'shelf', params: {} };
    this._mountEl = null;
    this._activeCleanup = null;
    this._rerenderScheduled = false;
  }

  setMountElement(el) {
    this._mountEl = el;
  }

  register(pattern, renderFn, opts = {}) {
    const normalized = this._normalize(pattern);
    return this._addHandler(normalized, renderFn, opts.priority ?? 1000, opts.extId || 'core');
  }

  override(targetRoute, renderFn, opts = {}) {
    const normalized = this._normalize(targetRoute);
    return this._addHandler(normalized, renderFn, opts.priority ?? 100, opts.extId || 'ext');
  }

  _addHandler(pattern, render, priority, extId) {
    const entry = { id: this._seq++, priority, extId, render };
    if (!this._handlers.has(pattern)) {
      this._handlers.set(pattern, []);
    }
    const list = this._handlers.get(pattern);
    list.push(entry);
    list.sort((a, b) => a.priority - b.priority || a.id - b.id);
    if (this._matchesCurrent(pattern)) {
      this.scheduleRefresh();
    }
    return () => {
      const idx = list.indexOf(entry);
      if (idx >= 0) list.splice(idx, 1);
      if (this._matchesCurrent(pattern)) {
        this.scheduleRefresh();
      }
    };
  }

  _normalize(pattern) {
    if (pattern === 'shelf') return '/';
    if (pattern === 'reader') return '/reader/:bookId/:chapterIndex';
    if (pattern === 'settings') return '/settings';
    return pattern.startsWith('/') || pattern === '*' ? pattern : `/${pattern}`;
  }

  _matchPattern(pattern, path) {
    if (pattern === '*') return { matched: true, params: {} };
    const patParts = pattern.split('/').filter(Boolean);
    const pathParts = path.split('/').filter(Boolean);
    if (patParts.length !== pathParts.length) return { matched: false, params: {} };
    const params = {};
    for (let i = 0; i < patParts.length; i++) {
      if (patParts[i].startsWith(':')) {
        params[patParts[i].slice(1)] = decodeURIComponent(pathParts[i]);
      } else if (patParts[i] !== pathParts[i]) {
        return { matched: false, params: {} };
      }
    }
    return { matched: true, params };
  }

  _matchesCurrent(pattern) {
    return this._matchPattern(pattern, this._current.path).matched;
  }

  async navigate(path, opts = {}) {
    const clean = path.startsWith('/') ? path : `/${path}`;
    const ev = await this.hooks.emit('route:beforeChange', {
      from: this._current.path,
      to: clean,
    });
    if (ev.canceled) return false;

    if (!opts.replace && this._current.path !== clean) {
      this._history.push(this._current.path);
    }
    this._current = { path: clean, name: this._routeName(clean), params: {} };
    if (location.hash !== `#${clean}`) {
      history.replaceState(null, '', `#${clean}`);
    }
    await this.renderCurrent();
    await this.hooks.emit('route:changed', { route: this.current() });
    return true;
  }

  _routeName(path) {
    if (path === '/') return 'shelf';
    if (path.startsWith('/reader/')) return 'reader';
    if (path === '/settings') return 'settings';
    return path.slice(1).split('/')[0] || 'shelf';
  }

  current() {
    return { ...this._current, params: { ...this._current.params } };
  }

  async back() {
    if (this._history.length > 0) {
      const prev = this._history.pop();
      await this.navigate(prev, { replace: true });
      return true;
    }
    if (this._current.path !== '/') {
      await this.navigate('/', { replace: true });
      return true;
    }
    return false;
  }

  scheduleRefresh() {
    if (this._rerenderScheduled) return;
    this._rerenderScheduled = true;
    queueMicrotask(() => {
      this._rerenderScheduled = false;
      this.renderCurrent();
    });
  }

  async renderCurrent() {
    if (!this._mountEl) return;
    if (typeof this._activeCleanup === 'function') {
      try { this._activeCleanup(); } catch (_) {}
      this._activeCleanup = null;
    }

    const path = this._current.path;
    const candidates = [];
    for (const [pattern, list] of this._handlers.entries()) {
      const m = this._matchPattern(pattern, path);
      if (m.matched) {
        for (const entry of list) {
          candidates.push({ entry, params: m.params, isWildcard: pattern === '*' });
        }
      }
    }
    // Specific routes beat wildcard unless wildcard has strictly lower priority
    candidates.sort((a, b) => a.entry.priority - b.entry.priority || a.entry.id - b.entry.id);

    this._mountEl.innerHTML = '';
    if (candidates.length === 0) {
      this._mountEl.textContent = `No route registered for ${path}`;
      return;
    }

    this._current.params = candidates[0].params;
    const runAt = async (index) => {
      const c = candidates[index];
      if (!c) return;
      const next = () => runAt(index + 1);
      return await c.entry.render(this._mountEl, {
        path,
        params: c.params,
        next,
      });
    };

    try {
      const cleanup = await runAt(0);
      if (typeof cleanup === 'function') {
        this._activeCleanup = cleanup;
      }
    } catch (err) {
      console.error(`[RouteRegistry] render error for ${path}`, err);
      this._mountEl.innerHTML = `<div class="rl-empty">Route error: ${err.message}</div>`;
    }
    this.slots.renderAll({ route: this.current() });
  }
}
