const DEFAULT_STRINGS = {
  'app.name': 'RustLeaf',
  'shelf.empty': 'No books yet',
  'shelf.import': '+ Import',
  'shelf.search': 'Search',
  'nav.settings': 'Settings',
  'nav.back': 'Back',
  'reader.prev': 'Prev',
  'reader.next': 'Next',
  'reader.toc': 'TOC',
  'reader.bookmark': 'Bookmark',
  'settings.title': 'Settings',
  'settings.appearance': 'Base Appearance',
  'settings.extensions': 'Extensions',
  'settings.recovery': 'Safe Mode & Recovery',
  'settings.installExt': 'Install .rlext / .zip',
};

export class I18nManager {
  constructor(hooks) {
    this.hooks = hooks;
    this._strings = { ...DEFAULT_STRINGS };
  }

  registerStrings(map) {
    const prev = {};
    for (const [k, v] of Object.entries(map || {})) {
      prev[k] = this._strings[k];
      this._strings[k] = v;
    }
    return () => {
      for (const [k, oldV] of Object.entries(prev)) {
        if (oldV === undefined) delete this._strings[k];
        else this._strings[k] = oldV;
      }
    };
  }

  t(key, fallback = key) {
    return this._strings[key] ?? fallback;
  }

  async resolveAll() {
    const merged = await this.hooks.filter('i18n:transform', { ...this._strings });
    this._strings = merged;
    return merged;
  }
}
