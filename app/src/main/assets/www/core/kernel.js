import { onNativeEvent, rpc } from './bridge.js';
import { ExtensionLoader } from './ext_loader.js';
import { HookBus } from './hooks.js';
import { I18nManager } from './i18n.js';
import { InputManager } from './input.js';
import { RouteRegistry } from './router.js';
import { ServiceRegistry } from './services.js';
import { SlotManager } from './slots.js';
import { BUILTIN_PRESETS, StyleManager } from './styles.js';
import { renderShell } from '../views/shell.js';
import { registerShelfView } from '../views/shelf.js';
import { registerReaderView } from '../views/reader.js';
import { registerSettingsView } from '../views/settings.js';

class RustLeafKernel {
  constructor() {
    this.hooks = new HookBus(async ({ extId, hookName, error, quarantine }) => {
      const msg = `[${hookName}] ${error?.message || error}`;
      await rpc('ext.logError', { extId, source: hookName, message: msg }).catch(() => {});
      if (quarantine) {
        await rpc('ext.setEnabled', { extId, enabled: false }).catch(() => {});
        await this.extLoader.deactivateExtension(extId);
        this.ui.toast(`Auto-disabled crashing extension: ${extId}`);
      }
    });

    this.services = new ServiceRegistry();
    this.styles = new StyleManager(this.hooks);
    this.slots = new SlotManager();
    this.router = new RouteRegistry(this.hooks, this.slots);
    this.input = new InputManager(this.hooks);
    this.i18n = new I18nManager(this.hooks);
    this.extLoader = new ExtensionLoader(this);

    this.commands = [];
    this.toolbarItems = [];
    this.settingsSections = [];
    this.deviceInfo = { safeMode: false };
    this._activeSettingsTokensDispose = null;
    this._readerState = { bookId: null, chapterIndex: 0, book: null, chapter: null, renderer: null, containerEl: null };
  }

  log(...args) {
    console.log('[RustLeaf]', ...args);
  }

  get ui() {
    const self = this;
    return {
      async toast(message, ms = 2400) {
        const filtered = await self.hooks.filter('toast:beforeShow', { message, ms });
        if (!filtered || !filtered.message) return;
        let root = document.querySelector('[data-rl-slot="toast-root"]');
        if (!root) {
          root = document.createElement('div');
          root.className = 'rl-toast-root';
          document.body.appendChild(root);
        }
        const el = document.createElement('div');
        el.className = 'rl-toast';
        el.textContent = filtered.message;
        root.appendChild(el);
        setTimeout(() => el.remove(), filtered.ms || ms);
      },
      confirm({ title = 'Confirm', message = '', confirmText = 'OK', cancelText = 'Cancel' }) {
        return new Promise((resolve) => {
          let settled = false;
          const finish = (val) => {
            if (settled) return;
            settled = true;
            resolve(val);
          };
          const close = self.ui.openModal({
            title,
            render(body) {
              const p = document.createElement('p');
              p.style.whiteSpace = 'pre-wrap';
              p.textContent = message;
              body.appendChild(p);
              const actions = document.createElement('div');
              actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:16px;';
              const cancelBtn = document.createElement('button');
              cancelBtn.textContent = cancelText;
              cancelBtn.onclick = () => { finish(false); close(); };
              const okBtn = document.createElement('button');
              okBtn.className = 'rl-btn-primary';
              okBtn.textContent = confirmText;
              okBtn.onclick = () => { finish(true); close(); };
              actions.append(cancelBtn, okBtn);
              body.appendChild(actions);
            },
            onClose: () => finish(false),
          });
        });
      },
      prompt({ title = 'Input', message = '', defaultValue = '' }) {
        return new Promise((resolve) => {
          const close = self.ui.openModal({
            title,
            render(body) {
              if (message) {
                const p = document.createElement('p');
                p.textContent = message;
                body.appendChild(p);
              }
              const input = document.createElement('input');
              input.type = 'text';
              input.value = defaultValue;
              input.style.width = '100%';
              body.appendChild(input);
              const actions = document.createElement('div');
              actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:16px;';
              const cancelBtn = document.createElement('button');
              cancelBtn.textContent = 'Cancel';
              cancelBtn.onclick = () => { close(); resolve(null); };
              const okBtn = document.createElement('button');
              okBtn.className = 'rl-btn-primary';
              okBtn.textContent = 'OK';
              okBtn.onclick = () => { close(); resolve(input.value); };
              actions.append(cancelBtn, okBtn);
              body.appendChild(actions);
              setTimeout(() => input.focus(), 50);
            },
          });
        });
      },
      openModal({ title = '', render, onClose }) {
        const host = document.querySelector('[data-rl-slot="modal-root"]') || document.body;
        const backdrop = document.createElement('div');
        backdrop.className = 'rl-modal-backdrop';
        const card = document.createElement('div');
        card.className = 'rl-modal-card';
        if (title) {
          const h = document.createElement('div');
          h.style.cssText = 'font-weight:600;font-size:16px;margin-bottom:10px;';
          h.textContent = title;
          card.appendChild(h);
        }
        const body = document.createElement('div');
        card.appendChild(body);
        backdrop.appendChild(card);
        const close = () => {
          backdrop.remove();
          if (onClose) onClose();
        };
        backdrop.addEventListener('click', (e) => {
          if (e.target === backdrop) close();
        });
        host.appendChild(backdrop);
        self.hooks.emit('dialog:beforeOpen', { title, el: card });
        if (render) render(body, close);
        return close;
      },
      openDrawer({ side = 'right', render }) {
        const slotName = side === 'left' ? 'left-drawer' : 'right-drawer';
        const host = document.querySelector(`[data-rl-slot="${slotName}"]`) || document.body;
        const drawer = document.createElement('div');
        drawer.className = `rl-drawer rl-drawer-${side}`;
        const backdrop = document.createElement('div');
        backdrop.className = 'rl-modal-backdrop';
        backdrop.style.zIndex = '54';
        const close = () => {
          backdrop.remove();
          drawer.remove();
        };
        backdrop.onclick = close;
        host.append(backdrop, drawer);
        if (render) render(drawer, close);
        return close;
      },
      openCommandPalette() {
        self.ui.openModal({
          title: 'Commands',
          render(body, close) {
            if (self.commands.length === 0) {
              body.textContent = 'No commands registered.';
              return;
            }
            for (const cmd of self.commands) {
              const btn = document.createElement('button');
              btn.style.cssText = 'width:100%;text-align:left;margin-bottom:6px;';
              btn.textContent = cmd.label || cmd.id;
              btn.onclick = () => {
                close();
                if (cmd.run) cmd.run();
              };
              body.appendChild(btn);
            }
          },
        });
      },
      registerToolbarItem(item) {
        self.toolbarItems.push(item);
        return () => {
          const i = self.toolbarItems.indexOf(item);
          if (i >= 0) self.toolbarItems.splice(i, 1);
        };
      },
      registerCommand(cmd) {
        self.commands.push(cmd);
        self.hooks.emit('command:register', cmd);
        return () => {
          const i = self.commands.indexOf(cmd);
          if (i >= 0) self.commands.splice(i, 1);
        };
      },
      registerSettingsSection(sec) {
        self.settingsSections.push(sec);
        return () => {
          const i = self.settingsSections.indexOf(sec);
          if (i >= 0) self.settingsSections.splice(i, 1);
        };
      },
    };
  }

  _registerCoreServices() {
    const self = this;

    this.services.register('library', {
      async list() {
        return await rpc('book.list');
      },
      async get(bookId) {
        return await rpc('book.get', { bookId });
      },
      async importViaPicker() {
        const picked = await rpc('fs.pickFile', {
          mimeTypes: [
            'application/epub+zip',
            'application/pdf',
            'application/x-cbz',
            'text/markdown',
            'text/plain',
            'application/octet-stream',
          ],
          multiple: false,
        });
        if (picked?.cancelled || !picked?.path) return null;
        return await this.importFromPath(picked.path, picked.name);
      },
      async importFromPath(sourcePath, originalName) {
        const meta = await self.hooks.filter('book:beforeImport', { sourcePath, originalName });
        const book = await rpc('book.import', meta);
        await self.hooks.emit('book:afterImport', { book });
        return book;
      },
      async delete(bookId) {
        await self.hooks.emit('book:beforeDelete', { bookId });
        const res = await rpc('book.delete', { bookId });
        await self.hooks.emit('book:afterDelete', { bookId });
        return res;
      },
      async updateMeta(bookId, patch) {
        return await rpc('book.updateMeta', { bookId, patch });
      },
    });

    this.services.register('chapterLoader', {
      async read(bookId, chapterIndex) {
        const req = await self.hooks.filter('chapter:beforeLoad', { bookId, chapterIndex });
        const ch = await rpc('chapter.read', req);
        ch.raw = await self.hooks.filter('chapter:transformRaw', ch.raw || '', { bookId, chapterIndex, chapter: ch });
        ch.html = await self.hooks.filter('chapter:transformHtml', ch.html || '', { bookId, chapterIndex, chapter: ch });
        return ch;
      },
    });

    this.services.register('reader', {
      open(bookId, chapterIndex = 0) {
        return self.router.navigate(`/reader/${encodeURIComponent(bookId)}/${chapterIndex}`);
      },
      openChapter(chapterIndex) {
        if (!self._readerState.bookId) return;
        return self.router.navigate(`/reader/${encodeURIComponent(self._readerState.bookId)}/${chapterIndex}`, { replace: true });
      },
      getState() {
        return { ...self._readerState };
      },
      setRenderer(fn) {
        const prev = self._readerState.renderer;
        self._readerState.renderer = fn;
        return () => {
          if (self._readerState.renderer === fn) self._readerState.renderer = prev;
        };
      },
      scrollTo(y) {
        if (self._readerState.containerEl) {
          self._readerState.containerEl.scrollTo({ top: y, behavior: 'smooth' });
        }
      },
      getContainerEl() {
        return self._readerState.containerEl;
      },
      rerenderChapter() {
        self.router.scheduleRefresh();
      },
    });

    this.services.register('search', {
      async query(scope, query, bookId = null) {
        const q = await self.hooks.filter('search:beforeQuery', { scope, query, bookId });
        let results = await rpc('search.query', q);
        results = await self.hooks.filter('search:transformResults', results, q);
        return results;
      },
    });

    this.services.register('annotations', {
      async list(bookId) {
        return await rpc('annotation.list', { bookId });
      },
      async save(ann) {
        const data = await self.hooks.filter('annotation:beforeSave', ann);
        const saved = await rpc('annotation.save', { ann: data });
        await self.hooks.emit('annotation:afterSave', { annotation: saved });
        return saved;
      },
      async delete(id, bookId = null) {
        await self.hooks.emit('annotation:beforeDelete', { id, bookId });
        return await rpc('annotation.delete', { id, bookId });
      },
    });

    this.services.register('storage', {
      get: (ns, key) => rpc('kv.get', { namespace: ns, key }),
      set: async (ns, key, value) => {
        const v = await self.hooks.filter('storage:beforeWrite', value, { namespace: ns, key });
        return await rpc('kv.set', { namespace: ns, key, value: v });
      },
      delete: (ns, key) => rpc('kv.delete', { namespace: ns, key }),
      list: (ns) => rpc('kv.list', { namespace: ns }),
    });

    this.services.register('theme', this.styles);
    this.services.register('router', this.router);
    this.services.register('input', this.input);
    this.services.register('i18n', this.i18n);
    this.services.register('notifications', this.ui);
    this.services.register('extManager', this.extLoader);
    this.services.register('settings', {
      getAll: () => rpc('kv.list', { namespace: 'settings' }),
      set: async (key, value) => {
        await rpc('kv.set', { namespace: 'settings', key, value });
        await self.applyBaseSettings();
      },
    });
  }

  async applyBaseSettings() {
    const s = (await rpc('kv.list', { namespace: 'settings' })) || {};
    const preset = BUILTIN_PRESETS[s.theme] || BUILTIN_PRESETS.light;
    if (this._activeSettingsTokensDispose) {
      this._activeSettingsTokensDispose();
    }
    this._activeSettingsTokensDispose = this.styles.setTokens(
      {
        ...preset.tokens,
        '--rl-text-size': `${s.fontSize || 18}px`,
        '--rl-line-height': String(s.lineHeight || 1.6),
        '--rl-pad-x': `${s.marginX || 20}px`,
        '--rl-measure': `${s.measure || 680}px`,
      },
      { priority: 50 }
    );
  }

  async boot() {
    await this.hooks.emit('app:boot');
    try {
      this.deviceInfo = await rpc('system.getDeviceInfo');
    } catch (_) {}

    this._registerCoreServices();

    // Render minimal layout shell defining all semantic [data-rl-slot] anchors
    const rootEl = document.getElementById('rl-root');
    const mainMount = await renderShell(rootEl, this);
    this.router.setMountElement(mainMount);

    // Register built-in views at lowest priority (1000) so extensions at priority 100 replace them cleanly
    registerShelfView(this);
    registerReaderView(this);
    registerSettingsView(this);

    // Wire native events -> HookBus
    onNativeEvent('system:insetsChanged', ({ top, right, bottom, left }) => {
      const s = document.documentElement.style;
      s.setProperty('--rl-inset-top', `${top}px`);
      s.setProperty('--rl-inset-right', `${right}px`);
      s.setProperty('--rl-inset-bottom', `${bottom}px`);
      s.setProperty('--rl-inset-left', `${left}px`);
    });

    onNativeEvent('system:lifecycle', (p) => {
      if (p?.state === 'pause') this.hooks.emit('app:pause', p);
      if (p?.state === 'resume') this.hooks.emit('app:resume', p);
      if (p?.state === 'lowMemory') this.hooks.emit('app:lowMemory', p);
      if (p?.state === 'systemThemeChanged') this.hooks.emit('app:systemThemeChanged', p);
    });

    onNativeEvent('system:fileIntent', async (fileObj) => {
      if (!fileObj?.path || !fileObj?.name) return;
      if (fileObj.name.endsWith('.rlext') || fileObj.name.endsWith('.zip')) {
        try {
          const entry = await rpc('ext.installArchive', { zipPath: fileObj.path });
          this.ui.toast(`Installed extension: ${entry.name}`);
          this.router.navigate('/settings');
        } catch (e) {
          this.ui.toast(`Extension install failed: ${e.message}`);
        }
      } else {
        try {
          const book = await this.services.get('library').importFromPath(fileObj.path, fileObj.name);
          this.ui.toast(`Imported: ${book.title}`);
          this.router.navigate(`/reader/${encodeURIComponent(book.id)}/0`);
        } catch (e) {
          this.ui.toast(`Import failed: ${e.message}`);
        }
      }
    });

    window.__rlHandleBack = () => {
      // Allow async hooks to cancel synchronously via quick fallback
      this.hooks.emit('app:beforeBack');
      const cur = this.router.current().path;
      if (cur !== '/') {
        this.router.back();
        return true;
      }
      return false;
    };

    await this.applyBaseSettings();
    await this.extLoader.bootEnabled(Boolean(this.deviceInfo.safeMode));

    const startHash = location.hash ? location.hash.slice(1) : '/';
    await this.router.navigate(startHash || '/', { replace: true });
    await this.hooks.emit('app:ready');

    // Mark boot healthy after 500ms without fatal crash so Safe Mode strike counter resets
    setTimeout(() => {
      rpc('safe.markBootHealthy').catch(() => {});
    }, 500);
  }
}

const kernel = new RustLeafKernel();
window.__rlKernel = kernel;
kernel.boot();
