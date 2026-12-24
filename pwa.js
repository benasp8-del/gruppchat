let deferredPrompt;
const displayMode = matchMedia('(display-mode: standalone)');
let installed = false;
let reloadForUpdate = false;
let registration;

addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  deferredPrompt = event;
});

function updateInstallVisibility() {
  const hidden = installed || displayMode.matches;
  for (const panel of document.querySelectorAll('[data-install-panel]')) panel.hidden = hidden;
}
addEventListener('appinstalled', () => {
  installed = true;
  deferredPrompt = undefined;
  updateInstallVisibility();
});
displayMode.addEventListener('change', updateInstallVisibility);

function setupInstallPanel() {
  const chromeOS = /CrOS/i.test(navigator.userAgent) || /Chrome OS/i.test(navigator.userAgentData?.platform || '');
  const edge = /Edg\//.test(navigator.userAgent);
  for (const panel of document.querySelectorAll('[data-install-panel]')) {
    const guide = panel.querySelector('details');
    panel.querySelector('[data-install-launch]').textContent = chromeOS
      ? 'Öppna Gruppchat från startprogrammet på Chromebook.'
      : 'Öppna Gruppchat från Start-menyn i Windows.';
    panel.querySelector('[data-install-fallback]').textContent = edge
      ? 'Öppna menyn …, välj Appar och installera Gruppchat. När det är klart finns appen i Start-menyn.'
      : 'Använd installationsikonen i adressfältet eller öppna Chrome-menyn ⋮ → Casta, spara och dela → Installera sidan som en app. På skolans Chromebook styr skolans inställningar om installation är tillåten.';
    panel.querySelector('button').addEventListener('click', async () => {
      guide.open = true;
      if (!deferredPrompt) return;
      const prompt = deferredPrompt;
      deferredPrompt = undefined;
      try {
        await prompt.prompt();
      } catch {
        // The browser menu remains available if the native prompt cannot open.
      }
    });
  }
  updateInstallVisibility();
}
function updateConnection() {
  document.getElementById('pwa-offline').hidden = navigator.onLine;
}
function showUpdate() {
  document.getElementById('pwa-update').hidden = false;
}

setupInstallPanel();
updateConnection();
addEventListener('online', updateConnection);
addEventListener('offline', updateConnection);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloadForUpdate) location.reload();
    else document.getElementById('pwa-update').hidden = true;
  });
  document.getElementById('pwa-reload').addEventListener('click', () => {
    if (!registration?.waiting) { location.reload(); return; }
    reloadForUpdate = true;
    registration.waiting.postMessage('activate-update');
  });
  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(result => {
    registration = result;
    if (result.waiting) showUpdate();
    result.addEventListener('updatefound', () => {
      const worker = result.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdate();
      });
    });
    let checked = Date.now();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - checked > 60000) {
        checked = Date.now();
        result.update().catch(() => {});
      }
    });
  }).catch(error => console.warn('Offlineläget kunde inte starta:', error.name));
}
