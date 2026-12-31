export class ServiceRegistry {
  constructor() {
    this._stacks = new Map(); // name -> [{ extId, impl, isWrap }]
  }

  register(name, impl, extId = 'core') {
    if (!this._stacks.has(name)) {
      this._stacks.set(name, []);
    }
    const token = { extId, impl, isWrap: false };
    this._stacks.get(name).push(token);
    return () => this._removeToken(name, token);
  }

  wrap(name, wrapperFn, ctx, extId = 'core') {
    const stack = this._stacks.get(name);
    if (!stack || stack.length === 0) {
      throw new Error(`Cannot wrap unregistered service: ${name}`);
    }
    const orig = this.get(name);
    const wrapped = wrapperFn(orig, ctx);
    const token = { extId, impl: wrapped, isWrap: true };
    stack.push(token);
    return () => this._removeToken(name, token);
  }

  replace(name, replacementImpl, extId = 'core') {
    if (!this._stacks.has(name)) {
      this._stacks.set(name, []);
    }
    const token = { extId, impl: replacementImpl, isWrap: false };
    this._stacks.get(name).push(token);
    return () => this._removeToken(name, token);
  }

  get(name) {
    const stack = this._stacks.get(name);
    if (!stack || stack.length === 0) return null;
    return stack[stack.length - 1].impl;
  }

  list() {
    return [...this._stacks.keys()];
  }

  _removeToken(name, token) {
    const stack = this._stacks.get(name);
    if (!stack) return;
    const idx = stack.indexOf(token);
    if (idx >= 0) stack.splice(idx, 1);
  }
}
