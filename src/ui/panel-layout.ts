/**
 * Wide-screen panel layout (#115). The scene settings panel (top left) and the simulation
 * controls (bottom left) share the left edge of the view. The simulation panel's height changes
 * with the window width (its buttons wrap) and with replay mode, so the settings panel cannot
 * reserve a fixed amount of room for it. This keeps the measured height in the
 * `--sim-panel-height` custom property on the settings panel, whose max-height (style.css)
 * subtracts it. On a short window the simulation panel's own max-height (#137) caps it and it
 * scrolls, leaving the settings panel a floor; the measurement is of that capped box. Phones
 * (#111) show one panel at a time in a drawer, and mobile.css ignores the property.
 *
 * The right edge works the same way (#154): the stick panel (top right) stops above the debug
 * overlay (bottom right, above the Help button) while the overlay shows. The overlay's height
 * depends on its rows and the font, so it is measured into `--debug-overlay-height` on the stick
 * panel. While the overlay is hidden it measures 0, and style.css does not use the property.
 */
export function bindPanelLayout(): void {
  const settingsPanel = requireElement('#settings-panel', HTMLElement);
  const simPanel = requireElement('#sim-panel', HTMLElement);
  const stickPanel = requireElement('#stick-panel', HTMLElement);
  const debugOverlay = requireElement('#debug-overlay', HTMLElement);
  // Without ResizeObserver, style.css falls back to an estimate. Its first notification arrives
  // once the panel is laid out, so there is no need to measure here as well.
  if (typeof ResizeObserver === 'undefined') return;
  keepHeight(simPanel, settingsPanel, '--sim-panel-height');
  keepHeight(debugOverlay, stickPanel, '--debug-overlay-height');
}

/** Keeps `measured`'s border-box height, px, in the custom property `name` on `target`. */
function keepHeight(measured: HTMLElement, target: HTMLElement, name: string): void {
  // The debug overlay's readout changes every frame; skip writes that would not change anything.
  let last = '';
  new ResizeObserver(() => {
    const value = `${measured.getBoundingClientRect().height}px`;
    if (value === last) return;
    last = value;
    target.style.setProperty(name, value);
  }).observe(measured);
}

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} not found`);
  }
  return element;
}
