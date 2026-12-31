# RustLeaf v5.0.0

A minimal, offline-first, hook-first Android book reader (`com.k.rustreader`, author: `K`).

Unlike traditional reader apps that lock plugins inside popup WebViews, **RustLeaf v5.0.0 renders the entire UI inside a single live host WebView** backed by a thin Kotlin host and a Rust native engine (`librustreader.so`). Built-in screens (Shelf, Reader, Settings) register on the **exact same public routes, slots, CSS tokens, and hooks** exposed to extensions.

## Architecture

1. **Rust Core (`rust-core/` → `librustreader.so`)**
   - Pinned `jni = "0.21.1"`, compiled with `cargo-ndk` for `arm64-v8a` with **16 KB ELF page-size alignment** (`-Wl,-z,max-page-size=16384`).
   - Handles atomic JSON storage, library/annotations/KV namespaces, EPUB/FB2/CBZ/MD/TXT parsing, offline full-text search, and safe `.rlext`/`.zip` inspection/installation (zip-slip, symlink, and zip-bomb protection).
   - **PDF rendering** is intentionally delegated to Android's built-in `android.graphics.pdf.PdfRenderer` via `PdfPageHandler` (`/pdf/<bookId>/<page>.png`) to avoid heavy C/C++ build dependencies.
2. **Thin Kotlin Host (`app/src/main/java/com/k/rustreader/`)**
   - Single `MainActivity` containing only one full-screen edge-to-edge `WebView` served over `WebViewAssetLoader` (`https://appassets.androidplatform.net/`).
   - `ExtAssetHandler` serves `/ext/<extId>/...`, `/books/<bookId>/...`, and `/covers/...` with strict canonical path enforcement.
   - `BridgeDispatcher` routes async JSON-RPC calls on `window.__rlNative`.
   - `SafeModeManager` automatically boots in Safe Mode after 2 early crashes or via the launcher shortcut.
3. **Vanilla ES Module Microkernel (`app/src/main/assets/www/`)**
   - Zero framework or build step (no React, Vue, Tailwind, or Node required at runtime).
   - `HookBus`, `ServiceRegistry`, `StyleManager`, `SlotManager`, `RouteRegistry`, `InputManager`, `I18nManager`, and `ExtensionLoader` with LIFO `Disposable` teardown.

## Building via GitHub Actions

1. Push this repository to GitHub on `main` (or trigger manually via **Actions → Run workflow**).
2. Download artifacts from the completed workflow run:
   - `RustLeaf-v5.0.0-arm64-v8a.apk` (installable debug-signed `arm64-v8a` APK)
   - `RustLeaf-example-extensions` (`ext-live-theme.rlext`, `ext-shelf-cards.rlext`, `ext-reader-power.rlext`)

## Installing & Testing the 3 Proof Extensions

1. Open **RustLeaf → Settings → Extensions → Install .rlext / .zip**.
2. Install each archive (extensions always start **disabled** until you confirm their permissions):
   - **`ext-live-theme.rlext`**: Restyles the real app colors/tokens and Android status/nav bars, plus adds an **Amber/Paper** toggle button in the top bar.
   - **`ext-shelf-cards.rlext`**: Replaces the actual `/` Shelf screen in place with a 2-column cover grid, format chips, and sort controls.
   - **`ext-reader-power.rlext`**: Adds a reading-time badge inside `reader-before-chapter`, adds **Copy Quote + Source** to text selection, and turns pages with Android volume keys.
3. Toggle any extension **OFF** to verify zero-residue rollback of its CSS, DOM nodes, routes, and hardware key bindings.

## Safe Mode Recovery

- **Launcher Shortcut:** Long-press the RustLeaf app icon → **Safe Mode (Disable Extensions)**.
- **Automatic Crash-Loop Protection:** If the app fails to report healthy boot twice in a row, Safe Mode triggers automatically on the next launch with a native dialog to disable or uninstall extensions.

See [`EXTENSION_API.md`](./EXTENSION_API.md) for the complete extension developer reference.
