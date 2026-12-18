import type { SceneState } from '@/engine/scene/SceneDirector';
import { el, svg } from '@/utilities/dom';
import './touch-controls.css';

export interface TouchControls {
  readonly element: HTMLElement;
  update(state: SceneState): void;
  /** Called when the start-up load ends. The cue waits for it. */
  ready(): void;
}

function chevron(direction: 'previous' | 'next'): SVGSVGElement {
  const root = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  root.append(svg('path', { d: direction === 'next' ? 'M9.5 5.5 16 12l-6.5 6.5' : 'M14.5 5.5 8 12l6.5 6.5' }));
  return root;
}

/**
 * Back and next buttons for phones, set in the letterbox bars beside the 16:9
 * stage. On the opening slide the next button is cued, so a first-time viewer
 * sees where to tap. Hidden on devices with a mouse.
 */
export function createTouchControls(handlers: { next(): void; previous(): void }): TouchControls {
  const button = (direction: 'previous' | 'next', label: string): HTMLButtonElement => {
    const node = el('button', {
      className: `touch-nav is-${direction}`,
      attrs: { type: 'button', 'aria-label': label },
      children: [el('span', { className: 'touch-nav-disc', children: [chevron(direction)] })],
    });
    node.addEventListener('click', () => handlers[direction]());
    return node;
  };

  const previous = button('previous', 'Previous');
  const next = button('next', 'Next');

  const element = el('div', { className: 'touch-controls', children: [previous, next] });

  let loaded = false;
  let opening = true;
  const cue = (): void => {
    next.classList.toggle('is-cued', loaded && opening);
  };

  return {
    element,
    update(state) {
      previous.disabled = state.index === 0 && state.beat === 0;
      next.disabled = state.index === state.total - 1 && state.beat >= state.beats - 1;
      opening = state.index === 0;
      cue();
    },
    ready() {
      loaded = true;
      cue();
    },
  };
}
