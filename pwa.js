let deferredPrompt;
const displayMode = matchMedia('(display-mode: standalone)');
let installed = false;
let prompting = false;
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
      : 'Om Chrome visar en installationsikon i adressfältet eller ett installationsalternativ i menyn kan du använda det.';
    const status = panel.querySelector('[data-install-status]');
    const school = chromeOS ? ' På en skol-Chromebook kan installation vara begränsad av skolans administratör.' : '';
    const button = panel.querySelector('button');
    button.addEventListener('click', async () => {
      guide.open = true;
      if (prompting) return;
      if (!deferredPrompt) {
        status.textContent = 'Webbläsarens installationsdialog är inte tillgänglig just nu.' + school;
        return;
      }
      const prompt = deferredPrompt;
      deferredPrompt = undefined;
      prompting = true;
      button.disabled = true;
      status.textContent = 'Väntar på ditt svar i installationsdialogen…';
      try {
        const result = await prompt.prompt();
        status.textContent = result.outcome === 'accepted'
          ? 'Installationen har bekräftats. Gruppchat visas i applistan när den är klar.'
          : 'Installationen avbröts. Du kan fortsätta använda Gruppchat i webbläsaren.';
      } catch {
        status.textContent = 'Installationsdialogen kunde inte öppnas. Gruppchat går fortfarande att använda i webbläsaren.' + school;
      } finally {
        prompting = false;
        button.disabled = false;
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
