export async function activate(ctx) {
  ctx.styles.injectCss(`
    .sc-toolbar { display:flex; flex-wrap:wrap; gap:6px; padding:12px 16px 4px; align-items:center; justify-content:space-between; }
    .sc-chips { display:flex; gap:6px; flex-wrap:wrap; }
    .sc-chip { font-size:12px; padding:4px 10px; border-radius:999px; border:1px solid var(--rl-border); background:var(--rl-surface); color:var(--rl-fg); }
    .sc-chip.active { background:var(--rl-accent); color:var(--rl-accent-fg); border-color:var(--rl-accent); }
    .sc-grid { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:12px; padding:12px 16px 24px; }
    .sc-card { background:var(--rl-surface); border:1px solid var(--rl-border); border-radius:var(--rl-radius); overflow:hidden; display:flex; flex-direction:column; cursor:pointer; }
    .sc-cover { aspect-ratio:3/4; background:var(--rl-surface-2); display:flex; align-items:center; justify-content:center; font-family:var(--rl-font-mono); font-size:12px; color:var(--rl-muted); overflow:hidden; }
    .sc-cover img { width:100%; height:100%; object-fit:cover; }
    .sc-info { padding:8px 10px; }
    .sc-title { font-weight:600; font-size:14px; line-height:1.25; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
    .sc-meta { font-size:11px; color:var(--rl-muted); margin-top:4px; }
  `);

  ctx.routes.override('shelf', async (mountEl) => {
    const topLeft = document.querySelector('[data-rl-slot="top-bar-left"]');
    const topCenter = document.querySelector('[data-rl-slot="top-bar-center"]');
    const topRight = document.querySelector('[data-rl-slot="top-bar-right"]');
    if (topLeft) topLeft.innerHTML = `<span style="font-weight:700;font-size:17px;">RustLeaf</span>`;
    if (topCenter) topCenter.innerHTML = '';
    if (topRight) {
      topRight.innerHTML = `
        <button class="rl-btn-primary" id="sc-import">+ Import</button>
        <button class="rl-btn-ghost" id="sc-settings">Settings</button>
      `;
      topRight.querySelector('#sc-import').onclick = async () => {
        const b = await ctx.library.importViaPicker();
        if (b) {
          ctx.ui.toast(`Imported: ${b.title}`);
          ctx.routes.navigate('/', { replace: true });
        }
      };
      topRight.querySelector('#sc-settings').onclick = () => ctx.routes.navigate('/settings');
    }

    const allBooks = (await ctx.library.list()) || [];
    let filterFmt = 'all';
    let sortMode = 'recent';

    mountEl.innerHTML = `
      <div class="sc-toolbar">
        <div class="sc-chips" id="sc-chips"></div>
        <select id="sc-sort">
          <option value="recent">Recent</option>
          <option value="title">Title A-Z</option>
          <option value="progress">Progress</option>
        </select>
      </div>
      <div class="sc-grid" id="sc-grid"></div>
    `;

    const formats = ['all', ...new Set(allBooks.map((b) => (b.format || '').toLowerCase()).filter(Boolean))];
    const chipsEl = mountEl.querySelector('#sc-chips');
    const gridEl = mountEl.querySelector('#sc-grid');
    const sortEl = mountEl.querySelector('#sc-sort');

    const renderGrid = () => {
      let list = filterFmt === 'all' ? [...allBooks] : allBooks.filter((b) => (b.format || '').toLowerCase() === filterFmt);
      if (sortMode === 'title') {
        list.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
      } else if (sortMode === 'progress') {
        list.sort((a, b) => (b.lastProgress || 0) - (a.lastProgress || 0));
      } else {
        list.sort((a, b) => (b.lastOpenedAt || b.addedAt || 0) - (a.lastOpenedAt || a.addedAt || 0));
      }

      chipsEl.innerHTML = '';
      for (const fmt of formats) {
        const chip = document.createElement('button');
        chip.className = `sc-chip ${filterFmt === fmt ? 'active' : ''}`;
        chip.textContent = fmt.toUpperCase();
        chip.onclick = () => {
          filterFmt = fmt;
          renderGrid();
        };
        chipsEl.appendChild(chip);
      }

      gridEl.innerHTML = '';
      if (list.length === 0) {
        gridEl.innerHTML = `<div class="rl-empty" style="grid-column:1/-1;">No matching books.</div>`;
        return;
      }

      for (const book of list) {
        const card = document.createElement('div');
        card.className = 'sc-card';
        const pct = Math.round((book.lastProgress || 0) * 100);
        card.innerHTML = `
          <div class="sc-cover">
            ${book.coverPath ? `<img src="${book.coverPath}" alt="" />` : `<span>${(book.format || 'BOOK').toUpperCase()}</span>`}
          </div>
          <div class="sc-info">
            <div class="sc-title"></div>
            <div class="sc-meta">${(book.format || '').toUpperCase()} · ${pct}%</div>
          </div>
        `;
        card.querySelector('.sc-title').textContent = book.title;
        card.onclick = () => ctx.reader.open(book.id, book.lastChapter || 0);
        gridEl.appendChild(card);
      }
    };

    sortEl.onchange = () => {
      sortMode = sortEl.value;
      renderGrid();
    };
    renderGrid();
  }, { priority: 100 });
}
