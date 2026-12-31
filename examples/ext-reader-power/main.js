export async function activate(ctx) {
  let currentReadingMinutes = 0;

  // 1. Estimate reading time and decorate chapter DOM subtly
  ctx.hooks.on('chapter:transformDom', (contentEl, { chapter }) => {
    const words = (chapter.raw || '').trim().split(/\s+/).filter(Boolean).length;
    currentReadingMinutes = Math.max(1, Math.round(words / 220));
    contentEl.dataset.rlEstMinutes = String(currentReadingMinutes);
  });

  // 2. Mount reading-time badge inside reader-before-chapter slot
  ctx.slots.mount('reader-before-chapter', {
    id: 'reading-time-badge',
    order: 10,
    render(el) {
      const state = ctx.reader.getState();
      if (!state || !state.chapter) return;
      const words = (state.chapter.raw || '').trim().split(/\s+/).filter(Boolean).length;
      const mins = Math.max(1, Math.round(words / 220));
      const badge = document.createElement('div');
      badge.style.cssText = 'font-size:12px;color:var(--rl-muted);max-width:var(--rl-measure);margin:0 auto 12px;font-family:var(--rl-font-mono);';
      badge.textContent = `~${mins} min read · ${words} words`;
      el.appendChild(badge);
    },
  });

  // 3. Add "Copy Quote + Source" action to text selection bar
  ctx.hooks.on('selection:menuItems', (items, { text, book, chapter }) => {
    return [
      ...items,
      {
        id: 'copy-quote-source',
        label: 'Copy Quote + Source',
        run: async () => {
          const source = `${book.title}${chapter?.title ? ` — ${chapter.title}` : ''}`;
          await ctx.system.clipboardWrite(`"${text}"\n— ${source}`);
          ctx.ui.toast('Quote copied with source');
          window.getSelection()?.removeAllRanges();
        },
      },
    ];
  });

  // 4. Enable hardware volume keys for smooth scrolling inside the reader
  ctx.input.enableVolumeKeys(true);
  ctx.hooks.on('input:volumeKey', ({ direction }) => {
    const wrap = ctx.reader.getContainerEl();
    if (!wrap) return;
    const step = wrap.clientHeight * 0.8;
    wrap.scrollBy({ top: direction === 'down' ? step : -step, behavior: 'smooth' });
  });
}
