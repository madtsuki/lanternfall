// Haptics for the phone controller. Android (and any browser with the Vibration API) gets real vibration patterns.
// iPhones have no Vibration API, but Safari 18+ plays a short system haptic when a switch-style checkbox is toggled
// through its label, so on iOS each "buzz" becomes one or more of those ticks. Elsewhere this does nothing.

const canVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
let label: HTMLLabelElement | null = null;

function iosTick() {
  if (!label) {
    label = document.createElement('label');
    label.setAttribute('aria-hidden', 'true');
    label.style.cssText =
      'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;left:-9px;top:-9px';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    label.appendChild(input);
    document.body.appendChild(label);
  }
  label.click();
}

/** buzz for `ms` milliseconds, or play a [on, off, on, ...] pattern */
export function haptic(pattern: number | number[]) {
  if (canVibrate) {
    navigator.vibrate(pattern);
    return;
  }
  // iOS: one tick per "on" segment; a long buzz (a takedown) becomes a few ticks in a row
  const on = typeof pattern === 'number' ? [pattern] : pattern.filter((_, i) => i % 2 === 0);
  let at = 0;
  for (const ms of on) {
    const ticks = ms >= 250 ? 3 : ms >= 100 ? 2 : 1;
    for (let k = 0; k < ticks; k++, at += 70) {
      if (at === 0) iosTick();
      else setTimeout(iosTick, at);
    }
    at += 40;
  }
}
