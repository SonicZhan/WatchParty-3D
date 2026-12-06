/* Anime.js 4.5.0 WAAPI; vendor/ANIMEJS-LICENSE.md. Decorative only. */
import { waapi } from './vendor/anime-waapi-4.5.0.js';

const dialog = document.querySelector('#settings-dialog');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const running = new Map();

function fadeIn(target, duration) {
  if (!target) return;
  running.get(target)?.cancel();
  running.delete(target);
  if (reduceMotion.matches) return;
  const animation = waapi.animate(target, { opacity: [0.84, 1], duration, ease: 'outQuad' });
  running.set(target, animation);
}

document.addEventListener('cinema-settings-open', () => fadeIn(dialog, 150));
document.addEventListener('cinema-settings-tab', event => fadeIn(event.detail?.panel, 120));
reduceMotion.addEventListener('change', () => {
  if (!reduceMotion.matches) return;
  for (const animation of running.values()) animation.cancel();
  running.clear();
});
dialog?.addEventListener('close', () => {
  for (const animation of running.values()) animation.cancel();
  running.clear();
});
