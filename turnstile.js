let captchaScript;
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve();
  captchaScript ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(fail, 15000);
    function fail() {
      clearTimeout(timer);
      script.remove();
      captchaScript = null;
      reject(new Error('Kunde inte ladda registreringskontrollen. Kontrollera skolnätet och försök igen.'));
    }
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onload = () => {
      clearTimeout(timer);
      if (window.turnstile) resolve();
      else fail();
    };
    script.onerror = fail;
    document.head.append(script);
  });
  return captchaScript;
}
export async function captchaToken({ siteKey, target, action }) {
  if (!siteKey) return undefined;
  await loadTurnstile();
  return new Promise((resolve, reject) => {
    let widget;
    const timer = setTimeout(() => fail('Registreringskontrollen tog för lång tid.'), 90000);
    let settled = false;
    function finish(callback, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      queueMicrotask(() => { if (widget != null) window.turnstile.remove(widget); });
      callback(result);
    }
    function fail(message) { finish(reject, new Error(message + ' Försök igen.')); }
    try {
      widget = window.turnstile.render(target, {
        sitekey: siteKey, execution: 'execute', appearance: 'interaction-only', theme: 'dark',
        retry: 'never', 'refresh-expired': 'never', language: 'sv', action,
        callback: token => token ? finish(resolve, token) : fail('Registreringskontrollen misslyckades.'),
        'error-callback': () => fail('Registreringskontrollen misslyckades.'),
        'expired-callback': () => fail('Registreringskontrollen löpte ut.'),
        'timeout-callback': () => fail('Registreringskontrollen tog för lång tid.')
      });
      window.turnstile.execute(target);
    } catch { fail('Registreringskontrollen kunde inte starta.'); }
  });
}
