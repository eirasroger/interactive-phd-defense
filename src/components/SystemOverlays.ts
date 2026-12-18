import { el } from '@/utilities/dom';
import './system-overlays.css';

export interface DiagnosticsOverlay {
  readonly element: HTMLElement;
  set(fps: number, visible: boolean): void;
}

/** FPS readout, toggled with `d`. */
export function createDiagnosticsOverlay(): DiagnosticsOverlay {
  const element = el('div', { className: 'diagnostics', attrs: { hidden: '' } });

  return {
    element,
    set(fps, visible) {
      element.toggleAttribute('hidden', !visible);
      if (visible) element.textContent = `${fps.toFixed(0)} fps`;
    },
  };
}

export interface ContextNotice {
  readonly element: HTMLElement;
  set(lost: boolean): void;
}

/** Shown while the WebGL context is lost. The browser usually restores it within seconds. */
export function createContextNotice(): ContextNotice {
  const element = el('div', {
    className: 'context-notice',
    attrs: { role: 'alert', hidden: '' },
    text: 'Restoring graphics…',
  });

  return {
    element,
    set(lost) {
      element.toggleAttribute('hidden', !lost);
    },
  };
}
