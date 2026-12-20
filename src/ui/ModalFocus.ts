/**
 * Keyboard focus for the full-screen dialogs (pause, results, controls).
 *
 * The overlays are shown and hidden by toggling their `hidden` class from several places, so this
 * watches that class instead of hooking every open/close path. While a dialog is up, focus moves
 * into it, everything else on the page is made `inert` and Tab wraps inside it. Focus is only
 * handed back when it came from another dialog: returning it to a HUD button would turn Space and
 * Enter (jump, replay) into clicks on that button during the ride.
 */
const DIALOG_IDS = ['controls-overlay', 'pause-overlay', 'finish-overlay'] as const;
const INITIAL_FOCUS: Record<string, string> = {
  'controls-overlay': 'controls-done-btn',
  'pause-overlay': 'resume-btn',
  'finish-overlay': 'retry-seed-btn',
};
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

export function bindModalFocus(): void {
  const dialogs = DIALOG_IDS.map((id) => document.getElementById(id)).filter((el): el is HTMLElement => !!el);
  if (dialogs.length === 0) return;
  const opener = new Map<HTMLElement, Element | null>();
  let top: HTMLElement | null = null;

  const isOpen = (el: HTMLElement) => !el.classList.contains('hidden');

  // Debug snapshot and loading screens can open over a dialog and must stay usable.
  const isOtherOverlay = (el: HTMLElement) =>
    el.classList.contains('overlay-screen') && !el.classList.contains('hidden') && !dialogs.includes(el);

  const sync = (): void => {
    const next = dialogs.find(isOpen) ?? null;
    if (next === top) return;
    const prev = top;
    const from = document.activeElement;
    top = next;
    for (const child of Array.from(document.body.children)) {
      if (child instanceof HTMLElement && child.tagName !== 'SCRIPT') child.inert = !!next && child !== next && !isOtherOverlay(child);
    }
    if (next) opener.set(next, from);
    // Closing: focus goes back only into a dialog still open beneath, never to a HUD button.
    const back = prev ? opener.get(prev) : null;
    if (prev) opener.delete(prev);
    if (next && prev && back instanceof HTMLElement && back.isConnected && next.contains(back)) {
      back.focus({ preventScroll: true });
    } else if (next) {
      document.getElementById(INITIAL_FOCUS[next.id] ?? '')?.focus({ preventScroll: true });
    } else if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  };

  // The controls modal opens on top of the pause card: the later dialog in DIALOG_IDS order wins.
  const observer = new MutationObserver(sync);
  for (const d of dialogs) observer.observe(d, { attributes: true, attributeFilter: ['class'] });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.defaultPrevented || !top) return;
    const items = Array.from(top.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (!active || !top.contains(active)) {
      e.preventDefault();
      first.focus();
    } else if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  });
  sync();
}
