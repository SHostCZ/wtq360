/**
 * Cross-platform Haptic Feedback for WTQ 360
 * - Uses navigator.vibrate on Android / Vibration API browsers
 * - Uses the iOS 17.4+ Safari native <input type="checkbox" switch> Taptic Engine trigger on iPhone
 */

let iosSwitchLabel = null;
let iosSwitchInput = null;
let lastHapticMs = 0;

function ensureIosSwitch() {
  if (iosSwitchLabel || typeof document === 'undefined') return;
  const wrap = document.createElement('div');
  wrap.style.cssText =
    'position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;';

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

  iosSwitchInput = input;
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

/**
 * Light tap (button press, target entered)
 */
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

/**
 * Crisp medium snap (photo captured)
 */
export function hapticCapture() {
  lastHapticMs = performance.now();
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(22);
  } else {
    triggerIosTaptic();
  }
}

/**
 * Celebratory double pulse (360° sphere completed)
 */
export function hapticSuccess() {
  lastHapticMs = performance.now();
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate([20, 65, 30]);
  } else {
    triggerIosTaptic();
    setTimeout(triggerIosTaptic, 110);
  }
}
