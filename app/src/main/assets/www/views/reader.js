export function registerReaderView(kernel) {
  kernel.router.register('reader', async (mountEl, { params }) => {
    const bookId = params.bookId;
    const chapterIndex = Math.max(0, parseInt(params.chapterIndex || '0', 10) || 0);

    const topBar = document.getElementById('rl-topbar');
    if (topBar) topBar.style.display = 'none';

    const book = await kernel.services.get('library').get(bookId);
    const chapter = await kernel.services.get('chapterLoader').read(bookId, chapterIndex);

    kernel._readerState.bookId = bookId;
    kernel._readerState.chapterIndex = chapterIndex;
    kernel._readerState.book = book;
    kernel._readerState.chapter = chapter;

    let hudVisible = false;
    mountEl.innerHTML = `
      <div class="rl-reader-hud-top rl-hud-hidden" id="rl-r-hud-top" data-rl-slot="reader-top-hud">
        <button class="rl-btn-ghost" id="rl-r-back">${kernel.i18n.t('nav.back')}</button>
        <div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;font-size:14px;">
          ${escapeHtml(book.title)} — ${escapeHtml(chapter.title || `Ch ${chapterIndex + 1}`)}
        </div>
        <button class="rl-btn-ghost" id="rl-r-toc">${kernel.i18n.t('reader.toc')}</button>
        <button class="rl-btn-ghost" id="rl-r-bm">${kernel.i18n.t('reader.bookmark')}</button>
      </div>

      <div class="rl-reader-wrap" id="rl-reader-wrap">
        <div data-rl-slot="reader-margin-left"></div>
        <div data-rl-slot="reader-before-chapter"></div>
        <article class="rl-reader-content" id="rl-reader-content"></article>
        <div data-rl-slot="reader-after-chapter"></div>
        <div data-rl-slot="reader-margin-right"></div>
      </div>

      <div class="rl-reader-progress"><div id="rl-r-prog-bar"></div></div>

      <div class="rl-reader-hud-bottom rl-hud-hidden" id="rl-r-hud-bottom" data-rl-slot="reader-bottom-hud">
        <button class="rl-btn-ghost" id="rl-r-prev">${kernel.i18n.t('reader.prev')}</button>
        <input type="range" id="rl-r-slider" min="0" max="100" value="0" style="flex:1;" />
        <span class="rl-mono" id="rl-r-pct">0%</span>
        <button class="rl-btn-ghost" id="rl-r-next">${kernel.i18n.t('reader.next')}</button>
      </div>

      <div class="rl-selection-bar" id="rl-sel-bar" data-rl-slot="reader-selection-bar" style="display:none;"></div>
    `;

    const wrap = mountEl.querySelector('#rl-reader-wrap');
    const contentEl = mountEl.querySelector('#rl-reader-content');
    const hudTop = mountEl.querySelector('#rl-r-hud-top');
    const hudBot = mountEl.querySelector('#rl-r-hud-bottom');
    const progBar = mountEl.querySelector('#rl-r-prog-bar');
    const slider = mountEl.querySelector('#rl-r-slider');
    const pctLabel = mountEl.querySelector('#rl-r-pct');
    const selBar = mountEl.querySelector('#rl-sel-bar');

    kernel._readerState.containerEl = wrap;

    const customRenderer = await kernel.hooks.filter(
      'reader:rendererResolve',
      kernel._readerState.renderer,
      { book, chapter }
    );

    await kernel.hooks.emit('chapter:beforeMount', { book, chapter, contentEl });

    if (typeof customRenderer === 'function') {
      await customRenderer(contentEl, { book, chapter, kernel });
    } else if (chapter.format === 'pdf') {
      await renderPdfPages(contentEl, bookId);
    } else {
      contentEl.innerHTML = chapter.html || '';
      if (chapter.resourcesBasePath) {
        rewriteRelativeAssets(contentEl, chapter.resourcesBasePath);
      }
    }

    await kernel.hooks.filter('chapter:transformDom', contentEl, { book, chapter });
    await kernel.hooks.emit('chapter:afterMount', { book, chapter, contentEl });

    const setHud = (visible) => {
      hudVisible = visible;
      hudTop.classList.toggle('rl-hud-hidden', !visible);
      hudBot.classList.toggle('rl-hud-hidden', !visible);
    };

    wrap.addEventListener('click', (e) => {
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;
      if (e.target.closest('a, button')) return;
      const zone = kernel.input.resolveTapZone(e.clientX, e.clientY, wrap.getBoundingClientRect());
      kernel.hooks.emit('input:tapZone', { zone, book, chapter });
      if (zone === 'center') {
        setHud(!hudVisible);
      } else if (zone === 'right') {
        wrap.scrollBy({ top: wrap.clientHeight * 0.85, behavior: 'smooth' });
      } else if (zone === 'left') {
        wrap.scrollBy({ top: -wrap.clientHeight * 0.85, behavior: 'smooth' });
      }
    });

    const onScroll = () => {
      const maxScroll = Math.max(wrap.scrollHeight - wrap.clientHeight, 1);
      const frac = Math.min(1, Math.max(0, wrap.scrollTop / maxScroll));
      const overall = book.chapterCount > 0 ? (chapterIndex + frac) / book.chapterCount : frac;
      const pct = Math.round(overall * 100);
      progBar.style.width = `${pct}%`;
      slider.value = String(Math.round(frac * 100));
      pctLabel.textContent = `${pct}%`;
      kernel.hooks.emit('chapter:progressChanged', { bookId, chapterIndex, progress: frac, overall });
    };
    wrap.addEventListener('scroll', onScroll, { passive: true });
    onScroll();

    // Persist progress gently on scroll settle
    let saveTimer = null;
    wrap.addEventListener('scroll', () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        const maxScroll = Math.max(wrap.scrollHeight - wrap.clientHeight, 1);
        const frac = Math.min(1, Math.max(0, wrap.scrollTop / maxScroll));
        const overall = book.chapterCount > 0 ? (chapterIndex + frac) / book.chapterCount : frac;
        kernel.services.get('library').updateMeta(bookId, {
          lastOpenedAt: Date.now(),
          lastChapter: chapterIndex,
          lastProgress: overall,
        }).catch(() => {});
      }, 600);
    }, { passive: true });

    slider.addEventListener('input', () => {
      const maxScroll = Math.max(wrap.scrollHeight - wrap.clientHeight, 0);
      wrap.scrollTop = (Number(slider.value) / 100) * maxScroll;
    });

    mountEl.querySelector('#rl-r-back').onclick = () => kernel.router.navigate('/');
    mountEl.querySelector('#rl-r-prev').onclick = () => {
      if (chapterIndex > 0) kernel.services.get('reader').openChapter(chapterIndex - 1);
    };
    mountEl.querySelector('#rl-r-next').onclick = () => {
      if (chapterIndex < book.chapterCount - 1) kernel.services.get('reader').openChapter(chapterIndex + 1);
    };

    mountEl.querySelector('#rl-r-bm').onclick = async () => {
      await kernel.services.get('annotations').save({
        bookId,
        chapterIndex,
        type: 'bookmark',
        quote: chapter.title || `Chapter ${chapterIndex + 1}`,
        note: '',
      });
      kernel.ui.toast('Bookmarked');
    };

    mountEl.querySelector('#rl-r-toc').onclick = async () => {
      let toc = await kernel.hooks.filter('chapter:tocTransform', book.chapters || [], { book });
      kernel.ui.openDrawer({
        side: 'right',
        render(drawer, close) {
          drawer.innerHTML = `<div data-rl-slot="reader-toc-top"></div><div style="font-weight:600;margin-bottom:8px;">Contents</div>`;
          for (const ch of toc) {
            const btn = document.createElement('button');
            btn.className = ch.index === chapterIndex ? 'rl-btn-primary' : 'rl-btn-ghost';
            btn.style.cssText = 'width:100%;text-align:left;margin-bottom:4px;';
            btn.textContent = ch.title || `Chapter ${ch.index + 1}`;
            btn.onclick = () => {
              close();
              kernel.services.get('reader').openChapter(ch.index);
            };
            drawer.appendChild(btn);
          }
          const bot = document.createElement('div');
          bot.dataset.rlSlot = 'reader-toc-bottom';
          drawer.appendChild(bot);
          kernel.slots.renderSlot('reader-toc-top', { book });
          kernel.slots.renderSlot('reader-toc-bottom', { book });
        },
      });
    };

    // Selection action bar with extension items
    const onSelectionChange = async () => {
      const sel = window.getSelection();
      const text = sel ? sel.toString().trim() : '';
      if (!text) {
        selBar.style.display = 'none';
        selBar.innerHTML = '';
        return;
      }
      await kernel.hooks.emit('selection:changed', { text, book, chapter });
      const defaultItems = [
        {
          id: 'highlight',
          label: 'Highlight',
          run: async () => {
            await kernel.services.get('annotations').save({
              bookId,
              chapterIndex,
              type: 'highlight',
              quote: text,
              note: '',
            });
            kernel.ui.toast('Saved highlight');
            sel.removeAllRanges();
          },
        },
      ];
      const items = await kernel.hooks.filter('selection:menuItems', defaultItems, { text, book, chapter });
      selBar.innerHTML = '';
      for (const item of items) {
        const b = document.createElement('button');
        b.textContent = item.label;
        b.onclick = () => item.run && item.run({ text, book, chapter });
        selBar.appendChild(b);
      }
      selBar.style.display = 'flex';
    };
    document.addEventListener('selectionchange', onSelectionChange);

    // Return cleanup function invoked by RouteRegistry when leaving Reader
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      kernel.hooks.emit('chapter:beforeUnmount', { book, chapter, contentEl });
      if (topBar) topBar.style.display = '';
      kernel._readerState.containerEl = null;
    };
  }, { priority: 1000 });
}

async function renderPdfPages(container, bookId) {
  const res = await fetch(`/pdf/${bookId}/meta.json`);
  if (!res.ok) {
    container.innerHTML = '<div class="rl-empty">Could not open PDF metadata.</div>';
    return;
  }
  const meta = await res.json();
  const count = meta.pageCount || 0;
  for (let i = 0; i < count; i++) {
    const img = document.createElement('img');
    img.className = 'rl-pdf-page';
    img.loading = 'lazy';
    img.alt = `Page ${i + 1}`;
    img.src = `/pdf/${bookId}/${i}.png`;
    container.appendChild(img);
  }
}

function rewriteRelativeAssets(el, basePath) {
  el.querySelectorAll('img[src]').forEach((img) => {
    const src = img.getAttribute('src');
    if (src && !src.startsWith('http') && !src.startsWith('/') && !src.startsWith('data:')) {
      img.setAttribute('src', basePath + src);
    }
  });
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
