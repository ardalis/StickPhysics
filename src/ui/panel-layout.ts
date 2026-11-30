/**
 * Wide-screen panel layout (#115). The scene settings panel (top left) and the simulation
 * controls (bottom left) share the left edge of the view. The simulation panel's height changes
 * with the window width (its buttons wrap) and with replay mode, so the settings panel cannot
 * reserve a fixed amount of room for it. This keeps the measured height in the
 * `--sim-panel-height` custom property on `#app`, which style.css subtracts from the settings
 * panel's max-height. Phones (#111) show one panel at a time in a drawer, and mobile.css ignores
 * the property.
 */
export function bindPanelLayout(
  app: HTMLElement = document.getElementById('app') as HTMLElement,
  simPanel: HTMLElement = document.getElementById('sim-panel') as HTMLElement,
): void {
  if (typeof ResizeObserver === 'undefined') return; // style.css falls back to an estimate
  const update = () =>
    app.style.setProperty('--sim-panel-height', `${simPanel.getBoundingClientRect().height}px`);
  new ResizeObserver(update).observe(simPanel, { box: 'border-box' });
  update();
}
