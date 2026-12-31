export async function renderShell(rootEl, kernel) {
  await kernel.hooks.emit('shell:beforeRender', { rootEl });

  rootEl.innerHTML = `
    <div class="rl-app-bg" data-rl-slot="app-bg-layer"></div>
    <header class="rl-topbar" id="rl-topbar">
      <div class="rl-topbar-group" data-rl-slot="top-bar-left"></div>
      <div class="rl-topbar-group rl-topbar-center" data-rl-slot="top-bar-center"></div>
      <div class="rl-topbar-group" data-rl-slot="top-bar-right"></div>
    </header>
    <div class="rl-sub-header" data-rl-slot="sub-header"></div>
    <main class="rl-main" id="rl-main"></main>
    <div class="rl-status-strip" data-rl-slot="status-strip"></div>
    <footer class="rl-bottombar" data-rl-slot="bottom-bar"></footer>
    <div data-rl-slot="left-drawer"></div>
    <div data-rl-slot="right-drawer"></div>
    <div data-rl-slot="floating-layer"></div>
    <div data-rl-slot="overlay-layer"></div>
    <div data-rl-slot="modal-root"></div>
    <div class="rl-toast-root" data-rl-slot="toast-root"></div>
  `;

  await kernel.hooks.emit('shell:afterRender', { rootEl });
  return rootEl.querySelector('#rl-main');
}
