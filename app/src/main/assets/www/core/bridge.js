let nextId = 1;
const pending = new Map();
const eventListeners = new Map();

window.__rlResolveRpc = (id, rawJson) => {
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  try {
    const env = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
    if (env && env.ok) {
      entry.resolve(env.data);
    } else {
      const err = new Error(env?.error?.message || 'Native RPC error');
      err.code = env?.error?.code || 'RPC_ERROR';
      entry.reject(err);
    }
  } catch (e) {
    entry.reject(e);
  }
};

window.__rlOnNativeEvent = (eventName, payloadJson) => {
  let payload = payloadJson;
  if (typeof payloadJson === 'string') {
    try { payload = JSON.parse(payloadJson); } catch (_) {}
  }
  const set = eventListeners.get(eventName);
  if (!set) return;
  for (const fn of [...set]) {
    try { fn(payload); } catch (err) {
      console.error(`[bridge] event listener error for ${eventName}`, err);
    }
  }
};

export function rpc(method, params = {}) {
  return new Promise((resolve, reject) => {
    if (!window.__rlNative || typeof window.__rlNative.post !== 'function') {
      reject(new Error(`Native bridge unavailable for method: ${method}`));
      return;
    }
    const id = nextId++;
    pending.set(id, { resolve, reject });
    window.__rlNative.post(JSON.stringify({ id, method, params }));
  });
}

export function onNativeEvent(eventName, handler) {
  let set = eventListeners.get(eventName);
  if (!set) {
    set = new Set();
    eventListeners.set(eventName, set);
  }
  set.add(handler);
  return () => set.delete(handler);
}
