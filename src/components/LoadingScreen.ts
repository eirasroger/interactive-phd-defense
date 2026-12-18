import { el } from '@/utilities/dom';
import './loading-screen.css';

export interface LoadingScreen {
  readonly element: HTMLElement;
  /** `phase` names the current step, for assistive technology. */
  set(loading: boolean, progress: number, phase?: string): void;
}

/**
 * Full-window loading screen, outside the scaled stage so it reads at phone
 * size. Coloured like the cloud the deck opens in, so leaving it dissolves
 * into the first frame. Adopts the copy in `index.html`, which is up before
 * any script runs.
 */
export function createLoadingScreen(): LoadingScreen {
  const element = document.querySelector<HTMLElement>('.loading-screen') ?? build();
  const fill = element.querySelector('.loading-screen-fill') as HTMLElement;
  const percent = element.querySelector('.loading-screen-percent') as HTMLElement;

  let shown = !element.hidden && element.classList.contains('is-visible');
  let reached = 0;

  element.addEventListener('transitionend', (event) => {
    if (event.target === element && element.classList.contains('is-leaving')) {
      element.classList.remove('is-leaving');
      element.hidden = true;
    }
  });

  return {
    element,
    set(loading, progress, phase) {
      if (!loading) {
        if (shown) {
          element.classList.remove('is-visible');
          element.classList.add('is-leaving');
        }
        shown = false;
        return;
      }
      if (!shown) {
        shown = true;
        reached = 0;
        if (!element.isConnected) document.querySelector('#viewport')?.append(element);
        element.hidden = false;
        element.classList.remove('is-leaving');
        // Next frame, so the entrance transition runs from the hidden state.
        requestAnimationFrame(() => element.classList.add('is-visible'));
      }
      // Never backwards: each phase reports its own sub-progress.
      reached = Math.max(reached, Math.min(Math.max(progress, 0), 1));
      fill.style.transform = `scaleX(${reached})`;
      percent.textContent = `${Math.round(reached * 100)}%`;
      if (phase) element.setAttribute('aria-label', phase);
    },
  };
}

function build(): HTMLElement {
  return el('div', {
    className: 'loading-screen',
    attrs: { role: 'status', 'aria-live': 'polite', hidden: '' },
    children: [
      el('div', {
        className: 'loading-screen-content',
        children: [
          el('div', {
            className: 'loading-screen-meta',
            children: [
              el('span', { className: 'loading-screen-label', text: 'Loading' }),
              el('span', { className: 'loading-screen-percent', text: '0%' }),
            ],
          }),
          el('div', { className: 'loading-screen-track', children: [el('span', { className: 'loading-screen-fill' })] }),
        ],
      }),
    ],
  });
}
