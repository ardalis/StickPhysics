/**
 * The panel drawer (#111). On compact screens (phones) the scene settings, stick and simulation
 * panels live in one drawer, closed by default so the 3D view fills the screen. The quick bar's
 * Panels button opens and closes it; its header has a tab per panel and a Close button. On wide
 * screens the drawer takes no box (mobile.css) and none of this shows.
 *
 * The panels stay where they are in the page; the drawer is its header (`#panel-drawer`) plus
 * whichever panel its tab selects. The state is on `#app` (class `drawer-open`, attribute
 * `data-drawer-tab`), so the stylesheet decides what it means at each width; this module only
 * keeps the state, the ARIA attributes and focus in step.
 */

/**
 * Compact screens: phones in portrait (under 768 px wide) and in landscape (a coarse pointer and
 * under 500 px tall). Repeated in src/mobile.css, which must stay the same.
 */
export const COMPACT_QUERY =
  '(max-width: 47.9375rem), (max-height: 31.25rem) and (pointer: coarse)';

/** The drawer's panels, by the tab that shows each. */
export const DRAWER_TABS = ['scene', 'stick', 'playback'] as const;
export type DrawerTab = (typeof DRAWER_TABS)[number];

export function isDrawerTab(value: string | undefined): value is DrawerTab {
  return (DRAWER_TABS as readonly string[]).includes(value ?? '');
}

export interface PanelDrawerHandle {
  readonly open: boolean;
  readonly tab: DrawerTab;
  /** Whether the compact layout applies now. */
  readonly compact: boolean;
  /** Opens the drawer (on `tab`, if given) and moves focus into it. */
  show(tab?: DrawerTab): void;
  /** Closes the drawer; focus goes back to the Panels button if it was inside. */
  hide(): void;
  toggle(): void;
}

export function bindPanelDrawer(): PanelDrawerHandle {
  const app = requireElement('#app', HTMLElement);
  const drawer = requireElement('#panel-drawer', HTMLElement);
  const panels = ['#settings-panel', '#stick-panel', '#sim-panel'].map((id) =>
    requireElement(id, HTMLElement),
  );
  const toggleButton = requireElement('#quick-drawer', HTMLButtonElement);
  const closeButton = requireElement('#drawer-close', HTMLButtonElement);
  const quickBar = requireElement('#quick-bar', HTMLElement);
  const tabButtons = [...drawer.querySelectorAll<HTMLButtonElement>('.drawer-tab')];
  const media = window.matchMedia(COMPACT_QUERY);

  let open = false;
  let tab: DrawerTab = 'scene';
  /** Whether focus is in the drawer: its header or one of its panels. */
  const hasFocus = () =>
    [drawer, ...panels].some((element) => element.contains(document.activeElement));

  const showState = () => {
    app.classList.toggle('drawer-open', open);
    toggleButton.setAttribute('aria-expanded', String(open));
    app.dataset.drawerTab = tab;
    for (const button of tabButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.tab === tab));
    }
  };

  /** The first thing to focus in the drawer: the selected tab. */
  const focusTarget = () => tabButtons.find((b) => b.dataset.tab === tab) ?? closeButton;

  const handle: PanelDrawerHandle = {
    get open() {
      return open;
    },
    get tab() {
      return tab;
    },
    get compact() {
      return media.matches;
    },
    show(next) {
      if (next) tab = next;
      open = true;
      showState();
      if (media.matches) focusTarget().focus();
    },
    hide() {
      const hadFocus = hasFocus();
      open = false;
      showState();
      if (hadFocus && media.matches) toggleButton.focus();
    },
    toggle() {
      if (open) handle.hide();
      else handle.show();
    },
  };

  toggleButton.addEventListener('click', () => handle.toggle());
  closeButton.addEventListener('click', () => handle.hide());
  for (const button of tabButtons) {
    button.addEventListener('click', () => {
      const next = button.dataset.tab;
      if (!isDrawerTab(next)) return;
      tab = next;
      showState();
    });
  }
  // Escape closes the drawer from inside it, unless something used the key first: a select's list,
  // or the replay, whose Escape exits it (its document listener was added before this one).
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !open || !media.matches) return;
    if (!hasFocus()) return;
    event.preventDefault();
    handle.hide();
  });

  // The drawer sits on top of the quick bar, whose height changes with its status line.
  const measureBar = () => {
    if (!media.matches) return;
    app.style.setProperty('--quick-bar-height', `${quickBar.getBoundingClientRect().height}px`);
  };
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(measureBar).observe(quickBar);
  media.addEventListener('change', measureBar);
  measureBar();

  showState();
  return handle;
}

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} not found`);
  }
  return element;
}
