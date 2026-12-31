# RustLeaf v5.0.0 — Extension API Reference

RustLeaf extensions are plain **`.rlext`** or **`.zip`** archives with zero build step and zero frameworks required. They execute inside the **live host WebView** (`https://appassets.androidplatform.net/`), with full access to CSS custom properties, DOM mount slots, hooks, routes, services, and Android system bridges.

## 1. Archive Layout

```text
my-extension.rlext   (plain ZIP)
├── manifest.json    (required, at archive root)
├── main.js          (entry ES module exporting activate(ctx))
└── theme.css        (optional, listed in manifest.styles)
```

Security caps enforced by Rust (`ext.inspectArchive`):
- Rejects `../`, absolute paths, null bytes, and symlinks.
- Enforces a 50 MB uncompressed limit and max 1,024 files.
- Newly installed extensions start **disabled** until approved and enabled by the user in Settings.

## 2. `manifest.json` Schema

```json
{
  "manifestVersion": 1,
  "id": "author.extension-name",
  "name": "Human Readable Name",
  "version": "1.0.0",
  "author": "Your Name",
  "description": "What this extension changes.",
  "entry": "main.js",
  "styles": ["theme.css"],
  "loadOrder": 100,
  "requires": [],
  "permissions": ["theme:css", "ui:slots"],
  "netHosts": []
}
```

### Permissions
- `library:read`, `library:write`
- `chapter:read`, `chapter:transform`
- `annotations:read`, `annotations:write`
- `storage:own`, `storage:appSettings`
- `theme:css` (live global CSS, tokens, fonts)
- `ui:slots`, `ui:commands`, `ui:modals`
- `ui:replaceRoutes` (replace `shelf`, `reader`, `settings`, or `*`)
- `core:override` (`services.replace`, `services.wrap`, `reader.setRenderer`)
- `host:dom` (direct `ctx.dom` access to `#rl-root` and `document.head`)
- `system:bars`, `system:hardware`, `system:clipboard`, `system:share`
- `file:export`, `file:import`
- `network` (scoped strictly to `netHosts`, or `["*"]`)
- `host:full` (grants all non-network capabilities)

## 3. Lifecycle

```js
export async function activate(ctx) {
  // Everything registered through ctx is automatically undone when disabled.
}

export async function deactivate() {
  // Optional extra cleanup hook.
}
```

All registrations via `ctx.hooks.on`, `ctx.styles.injectCss`, `ctx.styles.setTokens`, `ctx.slots.mount`, `ctx.routes.register`, `ctx.routes.override`, `ctx.services.wrap`, `ctx.services.replace`, `ctx.input.bindKey`, `ctx.input.enableVolumeKeys`, and `ctx.disposables.add` are torn down automatically in LIFO order when the extension is disabled or uninstalled.

## 4. `ctx` Surface

- `ctx.ext`: `{ id, name, version, permissions, baseUrl }`
- `ctx.hooks`: `on(name, fn, { priority, once })`, `off`, `filter(name, value, ctx)`, `emit(name, payload)`
- `ctx.services`: `get(name)`, `list()`, `wrap(name, (orig, ctx) => impl)`, `replace(name, impl)`
- `ctx.styles`: `injectCss(css, { layer, id })`, `setTokens(map, { priority })`, `getTokens()`, `registerPreset(preset)`, `loadFont(family, urlOrPath)`
- `ctx.slots`: `mount(slotName, { id, priority, order, render(el, state) })`, `list()`, `hideBuiltIn(slotName, selectorOrFlag)`
- `ctx.routes`: `register(pattern, renderFn)`, `override(targetRoute, renderFn, { priority })`, `navigate(path)`, `current()`, `back()`
- `ctx.ui`: `toast`, `confirm`, `prompt`, `openModal`, `openDrawer`, `openCommandPalette`, `registerToolbarItem`, `registerCommand`, `registerSettingsSection`
- `ctx.library`: `list`, `get`, `importViaPicker`, `delete`, `updateMeta`
- `ctx.reader`: `open`, `openChapter`, `getState`, `setRenderer`, `scrollTo`, `getContainerEl`, `rerenderChapter`
- `ctx.annotations`: `list`, `save`, `delete`
- `ctx.search`: `query(scope, q, bookId)`
- `ctx.storage`: `get`, `set`, `delete`, `list` (private `ext:<id>`), `readAppSettings`, `patchAppSettings`
- `ctx.input`: `bindKey`, `setTapZones`, `enableVolumeKeys`
- `ctx.system`: `setBars`, `setKeepScreenOn`, `setOrientation`, `setBrightness`, `clipboardWrite`, `clipboardRead`, `share`, `haptic`, `ttsSpeak`, `ttsStop`, `getDeviceInfo`, `exportFile`, `pickFile`
- `ctx.i18n`: `t(key, fallback)`, `registerStrings(map)`
- `ctx.net`: `fetch(url, opts)` (gated by `network` permission + `netHosts`)
- `ctx.api`: `expose(name, obj)`, `use(otherExtId)`
- `ctx.log`: `info`, `warn`, `error`
- `ctx.dom` (with `host:dom` or `host:full`): `{ root, head, query, queryAll }`

## 5. CSS Custom Properties (`:root`)

`--rl-bg`, `--rl-surface`, `--rl-surface-2`, `--rl-fg`, `--rl-muted`, `--rl-border`, `--rl-accent`, `--rl-accent-fg`, `--rl-danger`, `--rl-font-ui`, `--rl-font-reader`, `--rl-font-mono`, `--rl-text-size`, `--rl-line-height`, `--rl-measure`, `--rl-pad-x`, `--rl-pad-y`, `--rl-radius`, `--rl-shadow`, `--rl-inset-top`, `--rl-inset-right`, `--rl-inset-bottom`, `--rl-inset-left`, `--rl-bar-height`.

## 6. Named DOM Slots

- **Global shell:** `app-bg-layer`, `top-bar-left`, `top-bar-center`, `top-bar-right`, `sub-header`, `left-drawer`, `right-drawer`, `bottom-bar`, `floating-layer`, `overlay-layer`, `status-strip`, `modal-root`, `toast-root`
- **Shelf:** `shelf-header`, `shelf-before-list`, `shelf-empty`, `shelf-card-badge`, `shelf-card-meta`, `shelf-after-list`
- **Reader:** `reader-top-hud`, `reader-before-chapter`, `reader-margin-left`, `reader-margin-right`, `reader-after-chapter`, `reader-bottom-hud`, `reader-selection-bar`, `reader-toc-top`, `reader-toc-bottom`
- **Settings:** `settings-top`, `settings-extensions-header`, `settings-bottom`

## 7. Core Hooks

- **Lifecycle:** `app:boot`, `app:ready`, `app:pause`, `app:resume`, `app:lowMemory`, `app:systemThemeChanged`, `app:beforeBack`, `ext:enabled`, `ext:disabled`, `ext:error`, `route:beforeChange`, `route:changed`
- **Library & Import:** `book:beforeImport`, `book:afterImport`, `book:beforeDelete`, `book:afterDelete`, `cover:resolve`, `shelf:filterBooks`, `shelf:sortBooks`, `shelf:bookItemData`, `shelf:cardRender`
- **Reader & Chapter:** `chapter:beforeLoad`, `chapter:transformRaw`, `chapter:transformHtml`, `chapter:beforeMount`, `chapter:transformDom`, `chapter:afterMount`, `chapter:beforeUnmount`, `chapter:progressChanged`, `chapter:tocTransform`, `reader:rendererResolve`
- **Search:** `search:beforeQuery`, `search:transformResults`, `search:providers`
- **Annotations & Selection:** `selection:changed`, `selection:menuItems`, `annotation:beforeSave`, `annotation:afterSave`, `annotation:beforeDelete`, `annotation:renderHighlight`
- **UI & Chrome:** `toolbar:items`, `bottomBar:items`, `contextMenu:items`, `command:register`, `settings:sections`, `dialog:beforeOpen`, `toast:beforeShow`, `shell:beforeRender`, `shell:afterRender`, `i18n:transform`
- **Theme & Layout:** `theme:transformTokens`, `theme:changed`, `systemBars:transform`
- **Input & Hardware:** `input:keyDown`, `input:keyUp`, `input:volumeKey`, `input:tapZone`, `input:swipe`, `input:longPress`
- **Storage & Network:** `storage:beforeWrite`, `storage:afterRead`, `link:beforeOpen`, `network:beforeRequest`
