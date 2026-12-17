/** Two taps closer together than this (ms) are a double tap. */
const DOUBLE_TAP = 350;

/** Things that answer to a plain click, and so must keep getting one. */
const CLICKABLE = 'button, input, select, label, a, .weapon-panel, .overlay-screen';
/** The on-screen pad listens to pointer events, which survive a cancelled touch. */
const TOUCH_PAD = '.touch-controls';

const element = (target: EventTarget | null): Element | null => (target instanceof Element ? target : null);

/**
 * Keeps the page from zooming when the player taps fast or uses two thumbs. iOS ignores the viewport's
 * `user-scalable=no`, so besides `touch-action` in the stylesheet the gestures have to be cancelled by hand.
 */
export function installZoomGuard(isPlaying: () => boolean): void {
  const cancel = (e: Event) => {
    if (e.cancelable) e.preventDefault();
  };
  // Safari's own pinch events
  for (const type of ['gesturestart', 'gesturechange', 'gestureend', 'dblclick']) {
    document.addEventListener(type, cancel, { passive: false });
  }

  document.addEventListener(
    'touchstart',
    (e) => {
      if (!isPlaying()) return;
      const on = element(e.target);
      if (on?.closest(TOUCH_PAD) || !on?.closest(CLICKABLE)) cancel(e);
    },
    { passive: false }
  );

  let lastTap = -Infinity;
  document.addEventListener(
    'touchend',
    (e) => {
      const now = performance.now();
      if (now - lastTap < DOUBLE_TAP && !element(e.target)?.closest('button, input, select, label, a')) cancel(e);
      lastTap = now;
    },
    { passive: false }
  );
}
