/**
 * The recovery message (#126): shown over the 3D view when the simulation stops after an error,
 * with "Restart simulation", which starts a new physics worker and rebuilds the scene
 * (`main.ts`). Over the view rather than in the status line, so it shows on phones too, where
 * the status line is inside the closed drawer.
 */
export interface RecoveryPanelHandle {
  /** The simulation stopped: says why, and moves focus to Restart. */
  show(message: string): void;
  /** Restart was chosen: says so until the new scene is running. */
  showRestarting(): void;
  /** The simulation runs again. */
  hide(): void;
}

export function bindRecoveryPanel(onRestart: () => void): RecoveryPanelHandle {
  const panel = requireElement('#recovery', HTMLElement);
  const message = requireElement('#recovery-message', HTMLParagraphElement);
  const button = requireElement('#recovery-restart', HTMLButtonElement);

  button.addEventListener('click', () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    onRestart();
  });

  return {
    show(text) {
      panel.hidden = false;
      // Set after showing it, so the alert is announced.
      message.textContent = text;
      button.textContent = 'Restart simulation';
      button.removeAttribute('aria-disabled');
      button.focus();
    },
    showRestarting() {
      // `aria-disabled` rather than `disabled`, so focus stays on the button.
      button.setAttribute('aria-disabled', 'true');
      button.textContent = 'Restarting…';
    },
    hide() {
      if (panel.hidden) return;
      const hadFocus = panel.contains(document.activeElement);
      panel.hidden = true;
      message.textContent = '';
      // Focus would be lost with the panel: give it to the view the simulation runs in.
      if (hadFocus) document.querySelector<HTMLElement>('#scene')?.focus();
    },
  };
}

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`StickPhysics: ${selector} is missing from index.html`);
  }
  return element;
}
