/**
 * Cross-platform Haptic Feedback for WTQ 360
 * - Uses navigator.vibrate on Android / Vibration API browsers
 * - Uses pre-mounted <label style="display:none"><input type="checkbox" switch></label>
 *   triggered via label.click() inside user gestures for iOS Safari Taptic Engine.
 */

let iosHapticLabel = null;
let lastHapticMs = 0;

function mountIosHapticSwitch() {
  if (iosHapticLabel || typeof document === 'undefined' || !document.body) return;
  const label = document.createElement('label');
  label.setAttribute('aria-hidden', 'true');
  label.style.display = 'none';

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.setAttribute('switch', '');
  label.appendChild(input);

  document.body.appendChild(label);
  iosHapticLabel = label;
}

// Pre-mount immediately so the switch exists before the first user tap
if (typeof document !== 'undefined') {
  if (document.body) {
    mountIosHapticSwitch();
  } else {
    document.addEventListener('DOMContentLoaded', mountIosHapticSwitch, { once: true });
  }
}

function triggerIosTaptic() {
  if (!iosHapticLabel) mountIosHapticSwitch();
  if (!iosHapticLabel) return;
  try {
    iosHapticLabel.click();
  } catch {
    // Ignore on unsupported browsers
  }
}

export function hapticLight() {
  const now = performance.now();
  if (now - lastHapticMs < 50) return;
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
