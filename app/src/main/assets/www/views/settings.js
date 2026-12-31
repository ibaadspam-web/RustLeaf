import { rpc } from '../core/bridge.js';
import { PERMISSION_DESCRIPTIONS } from '../core/ext_loader.js';

export function registerSettingsView(kernel) {
  kernel.router.register('settings', async (mountEl) => {
    const topBar = document.getElementById('rl-topbar');
    if (topBar) topBar.style.display = '';

    document.querySelector('[data-rl-slot="top-bar-left"]').innerHTML =
      `<button class="rl-btn-ghost" id="rl-set-back">${kernel.i18n.t('nav.back')}</button>`;
    document.querySelector('[data-rl-slot="top-bar-center"]').textContent =
      kernel.i18n.t('settings.title');
    document.querySelector('[data-rl-slot="top-bar-right"]').innerHTML = '';

    document.getElementById('rl-set-back')?.addEventListener('click', () => kernel.router.back());

    const settings = (await kernel.services.get('settings').getAll()) || {};
    const extensions = (await rpc('ext.list')) || [];

    mountEl.innerHTML = `
      <div class="rl-settings">
        <div data-rl-slot="settings-top"></div>

        <section class="rl-group">
          <div class="rl-group-title">${kernel.i18n.t('settings.appearance')}</div>
          <div class="rl-row">
            <span>Theme</span>
            <select id="rl-opt-theme">
              <option value="light" ${settings.theme === 'light' ? 'selected' : ''}>Light</option>
              <option value="dark" ${settings.theme === 'dark' ? 'selected' : ''}>Dark</option>
              <option value="sepia" ${settings.theme === 'sepia' ? 'selected' : ''}>Sepia</option>
            </select>
          </div>
          <div class="rl-row">
            <span>Font Size (<span id="rl-opt-fs-val">${settings.fontSize || 18}</span>px)</span>
            <input type="range" id="rl-opt-fs" min="13" max="32" value="${settings.fontSize || 18}" />
          </div>
          <div class="rl-row">
            <span>Margins (<span id="rl-opt-mx-val">${settings.marginX || 20}</span>px)</span>
            <input type="range" id="rl-opt-mx" min="8" max="64" value="${settings.marginX || 20}" />
          </div>
        </section>

        <section class="rl-group">
          <div class="rl-group-title" style="display:flex;align-items:center;justify-content:space-between;">
            <span>${kernel.i18n.t('settings.extensions')}</span>
            <button class="rl-btn-primary" id="rl-ext-install" style="font-size:12px;padding:4px 10px;">
              ${kernel.i18n.t('settings.installExt')}
            </button>
          </div>
          <div data-rl-slot="settings-extensions-header"></div>
          <div id="rl-ext-list"></div>
        </section>

        <div id="rl-ext-settings-sections"></div>

        <section class="rl-group">
          <div class="rl-group-title">${kernel.i18n.t('settings.recovery')}</div>
          <div class="rl-row">
            <div>
              <div>Safe Mode</div>
              <div class="rl-row-sub">${kernel.deviceInfo.safeMode ? 'Currently active' : 'Inactive (normal boot)'}</div>
            </div>
            <button id="rl-safe-restart">Restart in Safe Mode</button>
          </div>
          <div class="rl-row">
            <div>Disable all extensions</div>
            <button class="rl-btn-danger" id="rl-safe-disable-all">Disable All</button>
          </div>
          <div class="rl-row">
            <div>Export library metadata backup</div>
            <button id="rl-safe-export">Export JSON</button>
          </div>
        </section>

        <div data-rl-slot="settings-bottom"></div>
      </div>
    `;

    mountEl.querySelector('#rl-opt-theme').addEventListener('change', (e) => {
      kernel.services.get('settings').set('theme', e.target.value);
    });
    const fsInput = mountEl.querySelector('#rl-opt-fs');
    fsInput.addEventListener('input', () => {
      mountEl.querySelector('#rl-opt-fs-val').textContent = fsInput.value;
      kernel.services.get('settings').set('fontSize', Number(fsInput.value));
    });
    const mxInput = mountEl.querySelector('#rl-opt-mx');
    mxInput.addEventListener('input', () => {
      mountEl.querySelector('#rl-opt-mx-val').textContent = mxInput.value;
      kernel.services.get('settings').set('marginX', Number(mxInput.value));
    });

    // Install .rlext / .zip
    mountEl.querySelector('#rl-ext-install').addEventListener('click', async () => {
      try {
        const picked = await rpc('fs.pickFile', {
          mimeTypes: ['application/zip', 'application/octet-stream'],
          multiple: false,
        });
        if (!picked?.path) return;
        const report = await rpc('ext.inspectArchive', { zipPath: picked.path });
        const m = report.manifest || {};
        const perms = m.permissions || [];
        const permList = perms.map((p) => `• ${p}: ${PERMISSION_DESCRIPTIONS[p] || 'Custom permission'}`).join('\n') || 'None';
        const ok = await kernel.ui.confirm({
          title: `Install ${m.name || m.id}?`,
          message: `Version ${m.version} by ${m.author || 'Unknown'}\n\nRequested permissions:\n${permList}\n\n(Installed disabled until you enable it.)`,
          confirmText: 'Install',
          cancelText: 'Cancel',
        });
        if (!ok) return;
        await rpc('ext.installArchive', { zipPath: picked.path });
        kernel.ui.toast(`Installed ${m.name}`);
        kernel.router.scheduleRefresh();
      } catch (e) {
        kernel.ui.toast(`Install failed: ${e.message}`);
      }
    });

    // Render installed extensions
    const extListEl = mountEl.querySelector('#rl-ext-list');
    if (extensions.length === 0) {
      extListEl.innerHTML = `<div class="rl-row"><span class="rl-row-sub">No extensions installed. Install an .rlext archive above.</span></div>`;
    } else {
      for (const ext of extensions) {
        const card = document.createElement('div');
        card.className = 'rl-ext-card';
        card.innerHTML = `
          <div class="rl-ext-head">
            <div>
              <strong>${ext.name}</strong> <span class="rl-mono">${ext.version}</span>
              <div class="rl-row-sub">${ext.description || ext.id}</div>
            </div>
            <span class="rl-badge">${ext.enabled ? 'ON' : 'OFF'}</span>
          </div>
          <div class="rl-ext-actions">
            <button class="${ext.enabled ? '' : 'rl-btn-primary'}" data-act="toggle">${ext.enabled ? 'Disable' : 'Enable'}</button>
            <button data-act="reload">Reload</button>
            <button data-act="perms">Permissions</button>
            <button data-act="logs">Logs (${(ext.errors || []).length})</button>
            <button class="rl-btn-danger" data-act="uninstall">Uninstall</button>
          </div>
        `;
        card.querySelector('[data-act="toggle"]').onclick = async () => {
          if (!ext.enabled) {
            const perms = ext.manifest?.permissions || [];
            const permText = perms.map((p) => `• ${p}: ${PERMISSION_DESCRIPTIONS[p] || p}`).join('\n') || 'None';
            const ok = await kernel.ui.confirm({
              title: `Enable ${ext.name}?`,
              message: `Allow these permissions?\n\n${permText}`,
              confirmText: 'Enable',
            });
            if (!ok) return;
            await rpc('ext.setEnabled', { extId: ext.id, enabled: true });
            const res = await kernel.extLoader.activateExtension({ ...ext, enabled: true });
            kernel.ui.toast(res.ok ? `Enabled ${ext.name}` : `Error: ${res.error}`);
          } else {
            await rpc('ext.setEnabled', { extId: ext.id, enabled: false });
            await kernel.extLoader.deactivateExtension(ext.id);
            kernel.ui.toast(`Disabled ${ext.name}`);
          }
          kernel.router.scheduleRefresh();
        };

        card.querySelector('[data-act="reload"]').onclick = async () => {
          await kernel.extLoader.reloadExtension(ext.id);
          kernel.ui.toast(`Reloaded ${ext.name}`);
        };

        card.querySelector('[data-act="perms"]').onclick = () => {
          const perms = ext.manifest?.permissions || [];
          kernel.ui.openModal({
            title: `${ext.name} — Permissions`,
            render(body) {
              body.innerHTML = perms.length
                ? perms.map((p) => `<div style="margin-bottom:6px;"><strong>${p}</strong><div class="rl-row-sub">${PERMISSION_DESCRIPTIONS[p] || ''}</div></div>`).join('')
                : 'No permissions requested.';
            },
          });
        };

        card.querySelector('[data-act="logs"]').onclick = async () => {
          const logs = (await rpc('ext.getErrors', { extId: ext.id })) || [];
          kernel.ui.openModal({
            title: `${ext.name} — Error Logs`,
            render(body) {
              if (logs.length === 0) {
                body.textContent = 'No errors recorded.';
                return;
              }
              body.innerHTML = logs.map((l) => `<div class="rl-mono" style="margin-bottom:8px;white-space:pre-wrap;">[${l.source}] ${l.message}</div>`).join('');
            },
          });
        };

        card.querySelector('[data-act="uninstall"]').onclick = async () => {
          const ok = await kernel.ui.confirm({
            title: `Uninstall ${ext.name}?`,
            message: 'This will remove the extension and immediately roll back its changes.',
            confirmText: 'Uninstall',
          });
          if (!ok) return;
          await kernel.extLoader.deactivateExtension(ext.id);
          await rpc('ext.uninstall', { extId: ext.id, wipeData: false });
          kernel.ui.toast(`Uninstalled ${ext.name}`);
          kernel.router.scheduleRefresh();
        };

        extListEl.appendChild(card);
      }
    }

    // Extension-registered settings sections
    const extraContainer = mountEl.querySelector('#rl-ext-settings-sections');
    const sections = await kernel.hooks.filter('settings:sections', [...kernel.settingsSections]);
    for (const sec of sections) {
      const group = document.createElement('section');
      group.className = 'rl-group';
      group.innerHTML = `<div class="rl-group-title">${sec.title || sec.id}</div>`;
      const body = document.createElement('div');
      body.style.padding = '10px 14px';
      if (sec.render) sec.render(body);
      group.appendChild(body);
      extraContainer.appendChild(group);
    }

    // Recovery buttons
    mountEl.querySelector('#rl-safe-restart').onclick = () => rpc('safe.restartSafeMode');
    mountEl.querySelector('#rl-safe-disable-all').onclick = async () => {
      await rpc('safe.disableAllExtensions');
      for (const id of [...kernel.extLoader.active.keys()]) {
        await kernel.extLoader.deactivateExtension(id);
      }
      kernel.ui.toast('All extensions disabled');
      kernel.router.scheduleRefresh();
    };
    mountEl.querySelector('#rl-safe-export').onclick = async () => {
      const books = await rpc('book.list');
      const exts = await rpc('ext.list');
      const payload = JSON.stringify({ version: '5.0.0', exportedAt: Date.now(), books, extensions: exts }, null, 2);
      const b64 = btoa(unescape(encodeURIComponent(payload)));
      await rpc('fs.exportFile', {
        filename: 'rustleaf-backup.json',
        mimeType: 'application/json',
        contentBase64: b64,
      });
    };
  }, { priority: 1000 });
}
