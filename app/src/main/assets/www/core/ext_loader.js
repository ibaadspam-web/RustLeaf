import { rpc } from './bridge.js';
import { DisposableBucket } from './disposable.js';

export const PERMISSION_DESCRIPTIONS = {
  'library:read': 'Read your book list and metadata',
  'library:write': 'Import, edit, or delete books',
  'chapter:read': 'Read chapter text and structure',
  'chapter:transform': 'Modify chapter HTML/DOM as you read',
  'annotations:read': 'Read bookmarks, highlights, and notes',
  'annotations:write': 'Create, edit, or delete annotations',
  'storage:own': 'Store private extension data',
  'storage:appSettings': 'Read and change global app settings',
  'theme:css': 'Inject live global CSS, tokens, and fonts',
  'ui:slots': 'Mount custom UI inside app slots',
  'ui:commands': 'Register toolbar items and commands',
  'ui:modals': 'Open modals and slide-out drawers',
  'ui:replaceRoutes': 'Completely replace Shelf, Reader, Settings, or shell',
  'core:override': 'Wrap or replace core engine services',
  'host:dom': 'Direct access to live host DOM and <head>',
  'system:bars': 'Change Android status and navigation bars',
  'system:hardware': 'Use volume keys, wake lock, orientation, brightness, haptics, TTS',
  'system:clipboard': 'Read and write clipboard text',
  'system:share': 'Open the Android share sheet',
  'file:export': 'Save exported files via SAF',
  'file:import': 'Pick files via SAF',
  'network': 'Make HTTP requests to declared hosts',
  'host:full': 'Full non-network access to all app APIs and DOM',
};

function hasPerm(perms, needed) {
  if (!Array.isArray(perms)) return false;
  if (perms.includes('host:full') && needed !== 'network') return true;
  return perms.includes(needed);
}

export class ExtensionLoader {
  constructor(kernel) {
    this.kernel = kernel;
    this.active = new Map(); // extId -> { entry, module, disposables, apis }
    this.exposedApis = new Map(); // extId -> { name: obj }
  }

  async bootEnabled(safeMode = false) {
    if (safeMode) {
      this.kernel.log('Safe Mode active — skipping all extensions');
      return;
    }
    const list = await rpc('ext.list');
    const enabled = (list || [])
      .filter((e) => e.enabled)
      .sort((a, b) => (a.manifest?.loadOrder ?? 100) - (b.manifest?.loadOrder ?? 100));

    for (const entry of enabled) {
      await this.activateExtension(entry);
    }
  }

  async activateExtension(entry) {
    const extId = entry.id;
    if (this.active.has(extId)) {
      await this.deactivateExtension(extId);
    }
    const manifest = entry.manifest || {};
    const perms = manifest.permissions || [];
    const baseUrl = `https://appassets.androidplatform.net/ext/${extId}`;
    const disposables = new DisposableBucket(extId);

    try {
      // 1. Inject declared manifest.styles directly into the live host <head>
      if (Array.isArray(manifest.styles) && hasPerm(perms, 'theme:css')) {
        for (const relCss of manifest.styles) {
          const cssUrl = `${baseUrl}/${relCss}?v=${Date.now()}`;
          const res = await fetch(cssUrl);
          if (res.ok) {
            const cssText = await res.text();
            disposables.add(
              this.kernel.styles.injectCss(cssText, {
                layer: 'theme',
                id: `ext-css:${extId}:${relCss}`,
                extId,
              })
            );
          }
        }
      }

      // 2. Build scoped + capability-gated ctx
      const ctx = this._createContext(entry, baseUrl, perms, disposables);

      // 3. Dynamically import extension ES module from /ext/<extId>/<entry>
      const entryFile = manifest.entry || 'main.js';
      const mod = await import(`${baseUrl}/${entryFile}?v=${Date.now()}`);
      this.active.set(extId, { entry, module: mod, disposables });

      if (typeof mod.activate === 'function') {
        await mod.activate(ctx);
      }

      await this.kernel.hooks.emit('ext:enabled', { extId, manifest });
      this.kernel.router.scheduleRefresh();
      return { ok: true };
    } catch (err) {
      disposables.disposeAll();
      this.active.delete(extId);
      const msg = err?.stack || err?.message || String(err);
      await rpc('ext.logError', { extId, source: 'activate', message: msg }).catch(() => {});
      await this.kernel.hooks.emit('ext:error', { extId, error: err });
      this.kernel.ui.toast(`Extension error (${extId}): ${err.message}`);
      return { ok: false, error: err.message };
    }
  }

  async deactivateExtension(extId) {
    const record = this.active.get(extId);
    if (!record) return;
    this.active.delete(extId);
    try {
      if (record.module && typeof record.module.deactivate === 'function') {
        await record.module.deactivate();
      }
    } catch (err) {
      console.warn(`[ExtLoader] deactivate error in ${extId}`, err);
    }
    this.kernel.hooks.removeByExt(extId);
    record.disposables.disposeAll();
    this.exposedApis.delete(extId);
    await this.kernel.hooks.emit('ext:disabled', { extId });
    this.kernel.router.scheduleRefresh();
  }

  async reloadExtension(extId) {
    const list = await rpc('ext.list');
    const entry = (list || []).find((e) => e.id === extId);
    if (!entry) return;
    await this.deactivateExtension(extId);
    if (entry.enabled) {
      await this.activateExtension(entry);
    }
  }

  _require(perms, needed, extId) {
    if (!hasPerm(perms, needed)) {
      throw new Error(`Extension '${extId}' lacks permission '${needed}'`);
    }
  }

  _createContext(entry, baseUrl, perms, disposables) {
    const k = this.kernel;
    const extId = entry.id;

    const ctx = {
      ext: {
        id: extId,
        name: entry.name,
        version: entry.version,
        permissions: [...perms],
        baseUrl,
      },
      disposables,
      hooks: {
        on: (name, handler, opts = {}) =>
          disposables.add(k.hooks.on(name, handler, { ...opts, extId })),
        off: (name, idOrFn) => k.hooks.off(name, idOrFn),
        filter: (name, value, context) => k.hooks.filter(name, value, context),
        emit: (name, payload) => k.hooks.emit(name, payload),
      },
      services: {
        get: (name) => k.services.get(name),
        list: () => k.services.list(),
        wrap: (name, wrapperFn) => {
          this._require(perms, 'core:override', extId);
          return disposables.add(k.services.wrap(name, wrapperFn, ctx, extId));
        },
        replace: (name, impl) => {
          this._require(perms, 'core:override', extId);
          return disposables.add(k.services.replace(name, impl, extId));
        },
      },
      styles: {
        injectCss: (cssText, opts = {}) => {
          this._require(perms, 'theme:css', extId);
          return disposables.add(k.styles.injectCss(cssText, { ...opts, extId }));
        },
        setTokens: (map, opts = {}) => {
          this._require(perms, 'theme:css', extId);
          return disposables.add(k.styles.setTokens(map, { ...opts, extId }));
        },
        getTokens: () => k.styles.getTokens(),
        registerPreset: (preset) => {
          this._require(perms, 'theme:css', extId);
          return disposables.add(k.styles.registerPreset(preset));
        },
        loadFont: async (family, urlOrPath) => {
          this._require(perms, 'theme:css', extId);
          const resolved = urlOrPath.startsWith('http') ? urlOrPath : `${baseUrl}/${urlOrPath}`;
          const dispose = await k.styles.loadFont(family, resolved);
          return disposables.add(dispose);
        },
      },
      slots: {
        mount: (slotName, spec) => {
          this._require(perms, 'ui:slots', extId);
          return disposables.add(k.slots.mount(slotName, { ...spec, extId }));
        },
        list: () => k.slots.list(),
        hideBuiltIn: (slotName, selectorOrFlag = true) => {
          this._require(perms, 'ui:slots', extId);
          return disposables.add(k.slots.hideBuiltIn(slotName, selectorOrFlag));
        },
      },
      routes: {
        register: (pattern, renderFn, opts = {}) => {
          this._require(perms, 'ui:slots', extId);
          return disposables.add(k.router.register(pattern, renderFn, { ...opts, extId }));
        },
        override: (targetRoute, renderFn, opts = {}) => {
          this._require(perms, 'ui:replaceRoutes', extId);
          return disposables.add(k.router.override(targetRoute, renderFn, { ...opts, extId }));
        },
        navigate: (path, opts) => k.router.navigate(path, opts),
        current: () => k.router.current(),
        back: () => k.router.back(),
      },
      ui: {
        toast: (msg, ms) => k.ui.toast(msg, ms),
        confirm: (opts) => k.ui.confirm(opts),
        prompt: (opts) => k.ui.prompt(opts),
        openModal: (opts) => {
          this._require(perms, 'ui:modals', extId);
          return k.ui.openModal(opts);
        },
        openDrawer: (opts) => {
          this._require(perms, 'ui:modals', extId);
          return k.ui.openDrawer(opts);
        },
        openCommandPalette: () => k.ui.openCommandPalette(),
        registerToolbarItem: (item) => {
          this._require(perms, 'ui:commands', extId);
          return disposables.add(k.ui.registerToolbarItem({ ...item, extId }));
        },
        registerCommand: (cmd) => {
          this._require(perms, 'ui:commands', extId);
          return disposables.add(k.ui.registerCommand({ ...cmd, extId }));
        },
        registerSettingsSection: (sec) => {
          this._require(perms, 'ui:slots', extId);
          return disposables.add(k.ui.registerSettingsSection({ ...sec, extId }));
        },
      },
      library: {
        list: () => {
          this._require(perms, 'library:read', extId);
          return k.services.get('library').list();
        },
        get: (bookId) => {
          this._require(perms, 'library:read', extId);
          return k.services.get('library').get(bookId);
        },
        importViaPicker: () => {
          this._require(perms, 'library:write', extId);
          return k.services.get('library').importViaPicker();
        },
        delete: (bookId) => {
          this._require(perms, 'library:write', extId);
          return k.services.get('library').delete(bookId);
        },
        updateMeta: (bookId, patch) => {
          this._require(perms, 'library:write', extId);
          return k.services.get('library').updateMeta(bookId, patch);
        },
      },
      reader: {
        open: (bookId, chapterIndex = 0) => k.services.get('reader').open(bookId, chapterIndex),
        openChapter: (chapterIndex) => k.services.get('reader').openChapter(chapterIndex),
        getState: () => k.services.get('reader').getState(),
        setRenderer: (fn) => {
          this._require(perms, 'core:override', extId);
          return disposables.add(k.services.get('reader').setRenderer(fn));
        },
        scrollTo: (y) => k.services.get('reader').scrollTo(y),
        getContainerEl: () => k.services.get('reader').getContainerEl(),
        rerenderChapter: () => k.services.get('reader').rerenderChapter(),
      },
      annotations: {
        list: (bookId) => {
          this._require(perms, 'annotations:read', extId);
          return k.services.get('annotations').list(bookId);
        },
        save: (ann) => {
          this._require(perms, 'annotations:write', extId);
          return k.services.get('annotations').save(ann);
        },
        delete: (id, bookId) => {
          this._require(perms, 'annotations:write', extId);
          return k.services.get('annotations').delete(id, bookId);
        },
      },
      search: {
        query: (scope, q, bookId) => k.services.get('search').query(scope, q, bookId),
      },
      storage: {
        get: (key) => rpc('kv.get', { namespace: `ext:${extId}`, key }),
        set: (key, value) => rpc('kv.set', { namespace: `ext:${extId}`, key, value }),
        delete: (key) => rpc('kv.delete', { namespace: `ext:${extId}`, key }),
        list: () => rpc('kv.list', { namespace: `ext:${extId}` }),
        readAppSettings: () => {
          this._require(perms, 'storage:appSettings', extId);
          return rpc('kv.list', { namespace: 'settings' });
        },
        patchAppSettings: async (patch) => {
          this._require(perms, 'storage:appSettings', extId);
          for (const [key, value] of Object.entries(patch || {})) {
            await rpc('kv.set', { namespace: 'settings', key, value });
          }
          await k.applyBaseSettings();
        },
      },
      input: {
        bindKey: (key, handler) => disposables.add(k.input.bindKey(key, handler)),
        setTapZones: (zones) => disposables.add(k.input.setTapZones(zones)),
        enableVolumeKeys: (enabled = true) => {
          this._require(perms, 'system:hardware', extId);
          return disposables.add(k.input.enableVolumeKeys(extId, enabled));
        },
      },
      system: {
        setBars: (spec) => {
          this._require(perms, 'system:bars', extId);
          return k.styles.syncSystemBars(spec);
        },
        setKeepScreenOn: (enabled) => {
          this._require(perms, 'system:hardware', extId);
          return rpc('system.setKeepScreenOn', { enabled });
        },
        setOrientation: (mode) => {
          this._require(perms, 'system:hardware', extId);
          return rpc('system.setOrientation', { mode });
        },
        setBrightness: (level) => {
          this._require(perms, 'system:hardware', extId);
          return rpc('system.setBrightness', { level });
        },
        clipboardWrite: (text) => {
          this._require(perms, 'system:clipboard', extId);
          return rpc('system.clipboardWrite', { text });
        },
        clipboardRead: () => {
          this._require(perms, 'system:clipboard', extId);
          return rpc('system.clipboardRead');
        },
        share: (title, text) => {
          this._require(perms, 'system:share', extId);
          return rpc('system.share', { title, text });
        },
        haptic: (type = 'light') => {
          this._require(perms, 'system:hardware', extId);
          return rpc('system.haptic', { type });
        },
        ttsSpeak: (opts) => {
          this._require(perms, 'system:hardware', extId);
          return rpc('system.ttsSpeak', opts);
        },
        ttsStop: () => {
          this._require(perms, 'system:hardware', extId);
          return rpc('system.ttsStop');
        },
        getDeviceInfo: () => rpc('system.getDeviceInfo'),
        exportFile: (opts) => {
          this._require(perms, 'file:export', extId);
          return rpc('fs.exportFile', opts);
        },
        pickFile: (opts) => {
          this._require(perms, 'file:import', extId);
          return rpc('fs.pickFile', opts);
        },
      },
      i18n: {
        t: (key, fallback) => k.i18n.t(key, fallback),
        registerStrings: (map) => disposables.add(k.i18n.registerStrings(map)),
      },
      net: {
        fetch: (url, opts = {}) => {
          this._require(perms, 'network', extId);
          return rpc('net.fetch', { extId, url, ...opts });
        },
      },
      api: {
        expose: (name, obj) => {
          if (!this.exposedApis.has(extId)) this.exposedApis.set(extId, {});
          this.exposedApis.get(extId)[name] = obj;
          return disposables.add(() => {
            const map = this.exposedApis.get(extId);
            if (map) delete map[name];
          });
        },
        use: (otherExtId) => this.exposedApis.get(otherExtId) || null,
      },
      log: {
        info: (...args) => console.info(`[ext:${extId}]`, ...args),
        warn: (...args) => console.warn(`[ext:${extId}]`, ...args),
        error: (...args) => {
          console.error(`[ext:${extId}]`, ...args);
          const msg = args.map((a) => (a?.stack || a?.message || String(a))).join(' ');
          rpc('ext.logError', { extId, source: 'log', message: msg }).catch(() => {});
        },
      },
    };

    if (hasPerm(perms, 'host:dom')) {
      ctx.dom = {
        root: document.getElementById('rl-root'),
        head: document.head,
        query: (sel) => document.querySelector(sel),
        queryAll: (sel) => [...document.querySelectorAll(sel)],
      };
    }

    return ctx;
  }
}
