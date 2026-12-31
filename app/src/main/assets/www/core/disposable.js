export class DisposableBucket {
  constructor(ownerId = 'core') {
    this.ownerId = ownerId;
    this._items = [];
    this._disposed = false;
  }

  add(fn) {
    if (typeof fn !== 'function') return fn;
    if (this._disposed) {
      try { fn(); } catch (_) {}
      return () => {};
    }
    const entry = { fn, active: true };
    this._items.push(entry);
    return () => {
      if (!entry.active) return;
      entry.active = false;
      try { entry.fn(); } catch (_) {}
    };
  }

  addInterval(fn, ms) {
    const id = setInterval(fn, ms);
    return this.add(() => clearInterval(id));
  }

  addTimeout(fn, ms) {
    const id = setTimeout(fn, ms);
    return this.add(() => clearTimeout(id));
  }

  addEventListener(target, type, handler, opts) {
    target.addEventListener(type, handler, opts);
    return this.add(() => target.removeEventListener(type, handler, opts));
  }

  disposeAll() {
    if (this._disposed) return;
    this._disposed = true;
    for (let i = this._items.length - 1; i >= 0; i--) {
      const entry = this._items[i];
      if (!entry.active) continue;
      entry.active = false;
      try { entry.fn(); } catch (err) {
        console.warn(`[Disposable:${this.ownerId}] teardown error`, err);
      }
    }
    this._items.length = 0;
  }
}
