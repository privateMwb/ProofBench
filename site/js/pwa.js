// Registers the service worker so the site is installable on Android (Chrome > Add to Home screen).
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  addEventListener('load', () => {
    const base = new URL('../sw.js', import.meta.url);
    navigator.serviceWorker.register(base, { scope: new URL('../', import.meta.url).pathname }).catch(() => {});
  });
}
