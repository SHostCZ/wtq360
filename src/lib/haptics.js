/**
 * Cross-platform Haptic Feedback for WTQ 360
 * - Uses navigator.vibrate on Android / Vibration API browsers
 * - Uses iOS 17.4+ Safari native <input type="checkbox" switch> Taptic Engine trigger
 *   (Note: iOS Safari requires the switch to be in-viewport with non-zero opacity,
 *    and only fires Taptic Engine inside direct user tap gestures.)
 */

let iosSwitchLabel = null;
let lastHapticMs = 0;

function ensureIosSwitch() {
  if (iosSwitchLabel || typeof document === 'undefined') return;
  const wrap = document.createElement('div');
  wrap.style.cssText =
    'position:fixed;bottom:0;right:0;width:4px;height:4px;opacity:0.001;pointer-events:none;z-index:-1;overflow:hidden;';

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  input.id = 'wtq-ios-haptic-switch';
  input.tabIndex = -1;

  const label = document.createElement('label');
  label.htmlFor = input.id;

  wrap.appendChild(input);
  wrap.appendChild(label);
  document.body.appendChild(wrap);

  iosSwitchLabel = label;
}

function triggerIosTaptic() {
  ensureIosSwitch();
  if (!iosSwitchLabel) return;
  try {
    iosSwitchLabel.click();
  } catch {
    // Ignore on unsupported browsers
  }
}

export function hapticLight() {
  const now = performance.now();
  if (now - lastHapticMs < 65) return;
  lastHapticMs = now;

  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(10);
  } else {
    triggerIosTaptic();
  }
}

export function hapticCapture() {
  lastHapticMs = performance.now();
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(22);
  } else {
    triggerIosTaptic();
  }
}

export function hapticSuccess() {
  lastHapticMs = performance.now();
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate([20, 65, 30]);
  } else {
    triggerIosTaptic();
    setTimeout(triggerIosTaptic, 110);
  }
}
