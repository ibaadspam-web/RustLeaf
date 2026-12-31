export class SlotManager {
  constructor() {
    this._entries = new Map(); // slotName -> entry[]
    this._hidden = new Map(); // slotName -> Set<selector | '__builtin__'>
    this._seq = 1;
    this._lastState = new Map();
  }

  mount(slotName, spec) {
    const entry = {
      uid: this._seq++,
      id: spec.id || `slot-${this._seq}`,
      extId: spec.extId || 'core',
      priority: typeof spec.priority === 'number' ? spec.priority : 100,
      order: typeof spec.order === 'number' ? spec.order : 100,
      render: spec.render,
      update: spec.update || null,
      unmount: spec.unmount || null,
      el: null,
    };
    if (!this._entries.has(slotName)) {
      this._entries.set(slotName, []);
    }
    const list = this._entries.get(slotName);
    list.push(entry);
    list.sort((a, b) => a.priority - b.priority || a.order - b.order || a.uid - b.uid);
    this.renderSlot(slotName, this._lastState.get(slotName) || {});
    return () => this.unmount(slotName, entry.uid);
  }

  unmount(slotName, uid) {
    const list = this._entries.get(slotName);
    if (!list) return;
    const idx = list.findIndex((e) => e.uid === uid);
    if (idx >= 0) {
      const entry = list[idx];
      list.splice(idx, 1);
      if (entry.unmount) {
        try { entry.unmount(entry.el); } catch (_) {}
      }
      if (entry.el) entry.el.remove();
      entry.el = null;
    }
  }

  hideBuiltIn(slotName, selectorOrFlag = true) {
    if (!this._hidden.has(slotName)) {
      this._hidden.set(slotName, new Set());
    }
    const key = selectorOrFlag === true ? '__builtin__' : String(selectorOrFlag);
    this._hidden.get(slotName).add(key);
    this.renderSlot(slotName, this._lastState.get(slotName) || {});
    return () => {
      const set = this._hidden.get(slotName);
      if (set) set.delete(key);
      this.renderSlot(slotName, this._lastState.get(slotName) || {});
    };
  }

  renderSlot(slotName, state = {}) {
    this._lastState.set(slotName, state);
    const hosts = document.querySelectorAll(`[data-rl-slot="${slotName}"]`);
    if (hosts.length === 0) return;

    const hiddenSet = this._hidden.get(slotName);
    const hideAllBuiltIn = hiddenSet?.has('__builtin__') || false;

    for (const host of hosts) {
      // Remove previously mounted slot extension wrappers so order is exact
      host.querySelectorAll(':scope > [data-rl-slot-entry]').forEach((n) => n.remove());

      // Toggle built-in children visibility
      host.querySelectorAll(':scope > [data-rl-builtin]').forEach((n) => {
        n.style.display = hideAllBuiltIn ? 'none' : '';
      });
      if (hiddenSet) {
        for (const sel of hiddenSet) {
          if (sel === '__builtin__') continue;
          try {
            host.querySelectorAll(sel).forEach((el) => { el.style.display = 'none'; });
          } catch (_) {}
        }
      }

      const list = this._entries.get(slotName) || [];
      for (const entry of list) {
        const wrapper = document.createElement('div');
        wrapper.dataset.rlSlotEntry = entry.id;
        wrapper.dataset.rlExt = entry.extId;
        wrapper.style.display = 'contents';
        try {
          entry.render(wrapper, state);
        } catch (err) {
          console.error(`[SlotManager] render error in '${slotName}' (${entry.extId})`, err);
        }
        entry.el = wrapper;
        host.appendChild(wrapper);
      }
    }
  }

  renderAll(state = {}) {
    document.querySelectorAll('[data-rl-slot]').forEach((el) => {
      const name = el.getAttribute('data-rl-slot');
      if (name) this.renderSlot(name, state);
    });
  }

  list() {
    const names = new Set([...this._entries.keys()]);
    document.querySelectorAll('[data-rl-slot]').forEach((el) => {
      const n = el.getAttribute('data-rl-slot');
      if (n) names.add(n);
    });
    return [...names];
  }
}
