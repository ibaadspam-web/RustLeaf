export function registerShelfView(kernel) {
  kernel.router.register('shelf', async (mountEl) => {
    const topBar = document.getElementById('rl-topbar');
    if (topBar) topBar.style.display = '';

    const leftSlot = document.querySelector('[data-rl-slot="top-bar-left"]');
    const centerSlot = document.querySelector('[data-rl-slot="top-bar-center"]');
    const rightSlot = document.querySelector('[data-rl-slot="top-bar-right"]');

    leftSlot.innerHTML = `<span data-rl-builtin style="font-weight:700;font-size:17px;">${kernel.i18n.t('app.name')}</span>`;
    centerSlot.innerHTML = '';
    rightSlot.innerHTML = `
      <button data-rl-builtin class="rl-btn-ghost" id="rl-btn-search">${kernel.i18n.t('shelf.search')}</button>
      <button data-rl-builtin class="rl-btn-primary" id="rl-btn-import">${kernel.i18n.t('shelf.import')}</button>
      <button data-rl-builtin class="rl-btn-ghost" id="rl-btn-settings">${kernel.i18n.t('nav.settings')}</button>
    `;

    // Let extensions append toolbar items
    const extraToolbar = await kernel.hooks.filter('toolbar:items', [], { route: 'shelf' });
    for (const item of [...kernel.toolbarItems, ...extraToolbar]) {
      if (item.routes && !item.routes.includes('shelf')) continue;
      const b = document.createElement('button');
      b.className = 'rl-btn-ghost';
      b.textContent = item.label || item.id;
      b.onclick = () => item.onClick && item.onClick();
      rightSlot.appendChild(b);
    }

    rightSlot.querySelector('#rl-btn-import')?.addEventListener('click', async () => {
      try {
        const book = await kernel.services.get('library').importViaPicker();
        if (book) {
          kernel.ui.toast(`Imported: ${book.title}`);
          kernel.router.scheduleRefresh();
        }
      } catch (e) {
        kernel.ui.toast(`Import failed: ${e.message}`);
      }
    });

    rightSlot.querySelector('#rl-btn-settings')?.addEventListener('click', () => {
      kernel.router.navigate('/settings');
    });

    let books = await kernel.services.get('library').list();
    books = await kernel.hooks.filter('shelf:filterBooks', books, { query: '' });
    books = await kernel.hooks.filter('shelf:sortBooks', books, { sort: 'recent' });

    mountEl.innerHTML = `
      <div data-rl-slot="shelf-header"></div>
      <div id="rl-search-box" style="display:none;padding:10px var(--rl-pad-x) 0;">
        <input type="search" id="rl-shelf-search-input" placeholder="Search library..." style="width:100%;" />
      </div>
      <div data-rl-slot="shelf-before-list"></div>
      <div class="rl-shelf" id="rl-shelf-list"></div>
      <div data-rl-slot="shelf-after-list"></div>
    `;

    const searchBox = mountEl.querySelector('#rl-search-box');
    const searchInput = mountEl.querySelector('#rl-shelf-search-input');
    rightSlot.querySelector('#rl-btn-search')?.addEventListener('click', () => {
      const open = searchBox.style.display !== 'none';
      searchBox.style.display = open ? 'none' : 'block';
      if (!open) searchInput.focus();
    });

    const listEl = mountEl.querySelector('#rl-shelf-list');

    async function renderItems(items) {
      listEl.innerHTML = '';
      if (!items || items.length === 0) {
        listEl.innerHTML = `
          <div class="rl-empty" data-rl-slot="shelf-empty">
            <div data-rl-builtin>
              <p>${kernel.i18n.t('shelf.empty')}</p>
              <button class="rl-btn-primary" id="rl-empty-import">${kernel.i18n.t('shelf.import')}</button>
            </div>
          </div>
        `;
        listEl.querySelector('#rl-empty-import')?.addEventListener('click', async () => {
          const b = await kernel.services.get('library').importViaPicker();
          if (b) kernel.router.scheduleRefresh();
        });
        kernel.slots.renderSlot('shelf-empty', { books: items });
        return;
      }

      for (const rawBook of items) {
        const book = await kernel.hooks.filter('shelf:bookItemData', rawBook);
        const pct = Math.round((book.lastProgress || 0) * 100);
        const card = document.createElement('div');
        card.className = 'rl-shelf-item';
        card.innerHTML = `
          <div class="rl-shelf-item-main">
            <div class="rl-shelf-title"></div>
            <div class="rl-shelf-meta" data-rl-slot="shelf-card-meta">
              <span data-rl-builtin>${book.author || 'Unknown'} · ${pct}%</span>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <span data-rl-slot="shelf-card-badge"></span>
            <span class="rl-badge">${book.format || 'book'}</span>
          </div>
        `;
        card.querySelector('.rl-shelf-title').textContent = book.title;
        card.addEventListener('click', () => {
          kernel.services.get('reader').open(book.id, book.lastChapter || 0);
        });

        let pressTimer = null;
        card.addEventListener('touchstart', () => {
          pressTimer = setTimeout(async () => {
            const ok = await kernel.ui.confirm({
              title: book.title,
              message: `Format: ${(book.format || '').toUpperCase()} • ${book.chapterCount || 1} chapter(s). Delete this book?`,
              confirmText: 'Delete',
              cancelText: 'Close',
            });
            if (ok) {
              await kernel.services.get('library').delete(book.id);
              kernel.ui.toast('Deleted');
              kernel.router.scheduleRefresh();
            }
          }, 550);
        }, { passive: true });
        card.addEventListener('touchend', () => clearTimeout(pressTimer));
        card.addEventListener('touchmove', () => clearTimeout(pressTimer));
        card.addEventListener('contextmenu', async (e) => {
          e.preventDefault();
          const ok = await kernel.ui.confirm({
            title: book.title,
            message: 'Delete this book from your library?',
            confirmText: 'Delete',
            cancelText: 'Cancel',
          });
          if (ok) {
            await kernel.services.get('library').delete(book.id);
            kernel.router.scheduleRefresh();
          }
        });

        const rendered = await kernel.hooks.filter('shelf:cardRender', card, { book });
        listEl.appendChild(rendered);
      }
    }

    await renderItems(books);

    let searchTimer = null;
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        const q = searchInput.value.trim();
        if (!q) {
          await renderItems(books);
          return;
        }
        const hits = await kernel.services.get('search').query('library', q);
        const byId = new Set(hits.map((h) => h.bookId));
        const lower = q.toLowerCase();
        const filtered = books.filter(
          (b) => byId.has(b.id) || (b.title || '').toLowerCase().includes(lower) || (b.author || '').toLowerCase().includes(lower)
        );
        await renderItems(filtered);
      }, 220);
    });
  }, { priority: 1000 });
}
