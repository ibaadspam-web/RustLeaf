export class HookBus {
  constructor(onError = null) {
    this._hooks = new Map();
    this._seq = 1;
    this._errorCounts = new Map();
    this._onError = onError;
  }

  on(name, handler, opts = {}) {
    const priority = typeof opts.priority === 'number' ? opts.priority : 100;
    const extId = opts.extId || 'core';
    const once = Boolean(opts.once);
    const entry = { id: this._seq++, handler, priority, extId, once };
    let list = this._hooks.get(name);
    if (!list) {
      list = [];
      this._hooks.set(name, list);
    }
    list.push(entry);
    list.sort((a, b) => a.priority - b.priority || a.id - b.id);
    return () => this.off(name, entry.id);
  }

  off(name, idOrHandler) {
    const list = this._hooks.get(name);
    if (!list) return;
    const idx = list.findIndex((e) => e.id === idOrHandler || e.handler === idOrHandler);
    if (idx >= 0) list.splice(idx, 1);
  }

  async filter(name, initialValue, context = {}) {
    const list = this._hooks.get(name);
    if (!list || list.length === 0) return initialValue;
    let current = initialValue;
    for (const entry of [...list]) {
      if (entry.once) this.off(name, entry.id);
      try {
        const res = await entry.handler(current, context);
        if (res !== undefined) current = res;
        this._resetErrorCount(entry.extId, name);
      } catch (err) {
        this._recordError(entry.extId, name, err);
      }
    }
    return current;
  }

  async emit(name, payload = {}) {
    const list = this._hooks.get(name);
    if (!list || list.length === 0) return payload;
    let canceled = false;
    const eventObj = (payload && typeof payload === 'object')
      ? Object.assign(payload, {
          cancel() { canceled = true; },
          get canceled() { return canceled; },
        })
      : { value: payload, cancel() { canceled = true; }, get canceled() { return canceled; } };

    for (const entry of [...list]) {
      if (entry.once) this.off(name, entry.id);
      try {
        await entry.handler(eventObj);
        this._resetErrorCount(entry.extId, name);
        if (canceled) break;
      } catch (err) {
        this._recordError(entry.extId, name, err);
      }
    }
    return eventObj;
  }

  removeByExt(extId) {
    for (const [name, list] of this._hooks.entries()) {
      const filtered = list.filter((e) => e.extId !== extId);
      if (filtered.length !== list.length) {
        this._hooks.set(name, filtered);
      }
    }
  }

  listNames() {
    return [...this._hooks.keys()];
  }

  _resetErrorCount(extId, hookName) {
    if (extId === 'core') return;
    this._errorCounts.delete(`${extId}:${hookName}`);
  }

  _recordError(extId, hookName, err) {
    console.error(`[HookBus] error in '${hookName}' (${extId})`, err);
    if (extId === 'core') return;
    const key = `${extId}:${hookName}`;
    const count = (this._errorCounts.get(key) || 0) + 1;
    this._errorCounts.set(key, count);
    if (this._onError) {
      this._onError({ extId, hookName, error: err, consecutiveCount: count, quarantine: count > 5 });
    }
  }
}
