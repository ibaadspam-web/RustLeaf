import { onNativeEvent, rpc } from './bridge.js';

export class InputManager {
  constructor(hooks) {
    this.hooks = hooks;
    this._keyBindings = new Map();
    this._volumeUsers = new Set();
    this._tapZones = [
      { id: 'left', xMin: 0, xMax: 0.3, yMin: 0, yMax: 1 },
      { id: 'center', xMin: 0.3, xMax: 0.7, yMin: 0, yMax: 1 },
      { id: 'right', xMin: 0.7, xMax: 1, yMin: 0, yMax: 1 },
    ];
    this._attach();
  }

  _attach() {
    window.addEventListener('keydown', (e) => {
      this.hooks.emit('input:keyDown', { key: e.key, code: e.code, originalEvent: e });
      const fn = this._keyBindings.get(e.key);
      if (fn) {
        try { fn(e); } catch (_) {}
      }
    });
    window.addEventListener('keyup', (e) => {
      this.hooks.emit('input:keyUp', { key: e.key, code: e.code, originalEvent: e });
    });

    onNativeEvent('system:keyDown', (payload) => {
      this.hooks.emit('input:keyDown', payload);
      if (payload?.key === 'VolumeUp' || payload?.key === 'VolumeDown') {
        this.hooks.emit('input:volumeKey', {
          direction: payload.key === 'VolumeUp' ? 'up' : 'down',
          key: payload.key,
          repeatCount: payload.repeatCount || 0,
        });
      }
    });
    onNativeEvent('system:keyUp', (payload) => {
      this.hooks.emit('input:keyUp', payload);
    });
  }

  bindKey(key, handler) {
    this._keyBindings.set(key, handler);
    return () => {
      if (this._keyBindings.get(key) === handler) {
        this._keyBindings.delete(key);
      }
    };
  }

  setTapZones(zones) {
    const prev = this._tapZones;
    this._tapZones = zones;
    return () => { this._tapZones = prev; };
  }

  resolveTapZone(clientX, clientY, rect) {
    const rx = (clientX - rect.left) / Math.max(rect.width, 1);
    const ry = (clientY - rect.top) / Math.max(rect.height, 1);
    for (const z of this._tapZones) {
      if (rx >= z.xMin && rx <= z.xMax && ry >= z.yMin && ry <= z.yMax) {
        return z.id;
      }
    }
    return 'center';
  }

  enableVolumeKeys(ownerId = 'core', enabled = true) {
    if (enabled) {
      this._volumeUsers.add(ownerId);
    } else {
      this._volumeUsers.delete(ownerId);
    }
    const want = this._volumeUsers.size > 0;
    rpc('system.setVolumeKeyIntercept', { enabled: want }).catch(() => {});
    return () => {
      this._volumeUsers.delete(ownerId);
      const stillWant = this._volumeUsers.size > 0;
      rpc('system.setVolumeKeyIntercept', { enabled: stillWant }).catch(() => {});
    };
  }
}
