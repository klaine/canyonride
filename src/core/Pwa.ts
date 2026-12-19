/** Chrome's "this site can be installed" event, which carries the prompt to show later. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/**
 * Registers the service worker that stores the game for offline play. Production builds only: the worker's
 * file list is written by `vite build` (see `serviceWorker()` in vite.config.ts), and a worker caching the
 * dev server's modules would serve stale code.
 */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const register = () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      // Not served over https, or storage is blocked: the game still runs, just not offline
    });
  };
  // Not before the page has finished loading, so the worker's downloads never compete with the first canyon
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

/** True when running as an installed app rather than in a browser tab. */
export function isInstalledApp(): boolean {
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return (
    iosStandalone ||
    (typeof window.matchMedia === 'function' &&
      (window.matchMedia('(display-mode: fullscreen)').matches ||
        window.matchMedia('(display-mode: standalone)').matches))
  );
}

/**
 * Shows `button` while the browser is offering to install the game, and runs the browser's install prompt
 * when it is pressed. Browsers without that offer (Safari: Share, then Add to Home Screen) never show it.
 */
export function bindInstallButton(button: HTMLElement | null): void {
  if (!button) return;
  let offer: InstallPromptEvent | null = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    // Keep the browser's own banner away; the button on the title card makes the offer instead
    e.preventDefault();
    offer = e as InstallPromptEvent;
    button.classList.remove('hidden');
  });
  window.addEventListener('appinstalled', () => {
    offer = null;
    button.classList.add('hidden');
  });
  button.addEventListener('click', () => {
    const pending = offer;
    if (!pending) return;
    offer = null;
    button.classList.add('hidden');
    void pending
      .prompt()
      .then(() => pending.userChoice)
      .catch(() => undefined);
  });
}
