import './style.css';
import {
  deviceOrientationToQuat,
  yawPitchToQuat,
  extractYawRad,
  applyYawOffset,
  quatRotateVec,
  angleBetweenDeg,
  quatAngleDeg,
  generateSphereTargets
} from './lib/math3d.js';
import { renderArHud, selectNextTarget, computeGuidanceText } from './lib/arHud.js';
import { stitchEquirectangular } from './lib/stitcher.js';
import { injectGpanoIntoBlob } from './lib/gpano.js';
import { createViewer360 } from './lib/viewer360.js';
import { unlockAudio, playShutterSound, playCompleteChime } from './lib/audio.js';
import { hapticLight, hapticCapture, hapticSuccess } from './lib/haptics.js';

// Register Service Worker for iOS PWA
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// DOM Elements
const videoEl = document.getElementById('camera-video');
const demoBgCanvas = document.getElementById('demo-bg-canvas');
const hudCanvas = document.getElementById('ar-hud-canvas');
const shutterFlashEl = document.getElementById('shutter-flash');
const iosInstallTip = document.getElementById('ios-install-tip');
const dismissTipBtn = document.getElementById('dismiss-tip-btn');

const startScreen = document.getElementById('start-screen');
const startErrorEl = document.getElementById('start-error');
const startCameraBtn = document.getElementById('start-camera-btn');
const startDemoBtn = document.getElementById('start-demo-btn');

const captureUi = document.getElementById('capture-ui');
const guidanceTitleEl = document.getElementById('guidance-title');
const guidanceSubEl = document.getElementById('guidance-sub');
const guidanceProgressFill = document.getElementById('guidance-progress-fill');
const resetCaptureBtn = document.getElementById('reset-capture-btn');
const undoShotBtn = document.getElementById('undo-shot-btn');
const manualCaptureBtn = document.getElementById('manual-capture-btn');
const shotCountBadge = document.getElementById('shot-count-badge');
const finishCaptureBtn = document.getElementById('finish-capture-btn');

const stitchScreen = document.getElementById('stitch-screen');
const stitchTitleEl = document.getElementById('stitch-title');
const stitchSubEl = document.getElementById('stitch-sub');
const stitchBarFill = document.getElementById('stitch-bar-fill');
const stitchPercentEl = document.getElementById('stitch-percent');

const resultScreen = document.getElementById('result-screen');
const viewerCanvas = document.getElementById('viewer-360-canvas');
const resultDragHint = document.getElementById('result-drag-hint');
const toggleGyroViewerBtn = document.getElementById('toggle-gyro-viewer-btn');
const newPhotoBtn = document.getElementById('new-photo-btn');
const savePhotosBtn = document.getElementById('save-photos-btn');
const downloadJpgBtn = document.getElementById('download-jpg-btn');
const saveStatusNote = document.getElementById('save-status-note');

// Offscreen canvas for grabbing frames
const grabCanvas = document.createElement('canvas');
const grabCtx = grabCanvas.getContext('2d', { willReadFrequently: true });

// Constants
const LOCK_ANGLE_DEG = 3.0;       // Must be strictly inside the target dot
const LOCK_HOLD_MS = 480;         // Hold completely still inside dot before auto-shutter
const STEADY_DEG_PER_SEC = 6.5;   // Strict stillness threshold (deg/s)
const DEFAULT_VFOV_DEG = 70;      // Typical iPhone 1x portrait vertical FOV
const OUTPUT_WIDTH = 4096;
const OUTPUT_HEIGHT = 2048;

// App State
let mode = 'start'; // 'start' | 'capture' | 'stitching' | 'result'
let isDemoMode = false;
let mediaStream = null;
let rafId = 0;
let viewerInstance = null;

let targets = generateSphereTargets();
let capturedShots = []; // { targetId, imageData, width, height, quat, vFovDeg }

let rawQuat = [0, 0, 0, 1];
let currentQuat = [0, 0, 0, 1];
let prevQuat = [0, 0, 0, 1];
let smoothedDegPerSec = 0;
let hasGyroSample = false;
let yawOffsetRad = null;

// Demo mode virtual camera
let demoYaw = 0;
let demoPitch = 0;
let demoDragging = false;
let demoLastX = 0;
let demoLastY = 0;

// Auto-lock state
let activeLockTarget = null;
let lockElapsedMs = 0;
let lastFrameMs = 0;

// Final export state
let finalBlob = null;
let finalFilename = 'WTQ360.jpg';

// Show iOS Add-to-Home-Screen tip if running in Mobile Safari (not standalone)
const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
if (isIos && !isStandalone) {
  iosInstallTip.classList.remove('hidden');
}
dismissTipBtn.addEventListener('click', () => iosInstallTip.classList.add('hidden'));

function showStartError(msg) {
  startErrorEl.textContent = msg;
  startErrorEl.classList.remove('hidden');
}

function clearStartError() {
  startErrorEl.classList.add('hidden');
}

function getScreenAngle() {
  if (screen.orientation && typeof screen.orientation.angle === 'number') {
    return screen.orientation.angle;
  }
  return typeof window.orientation === 'number' ? window.orientation : 0;
}

function handleDeviceOrientation(e) {
  if (e.alpha === null || e.beta === null || e.gamma === null) return;
  rawQuat = deviceOrientationToQuat(e.alpha, e.beta, e.gamma, getScreenAngle());
  hasGyroSample = true;

  if (yawOffsetRad === null) {
    // Zero initial heading so target #0 is directly in front of the user
    yawOffsetRad = extractYawRad(rawQuat);
  }
  currentQuat = applyYawOffset(rawQuat, yawOffsetRad);
}

/**
 * Start real iPhone camera + gyroscope capture
 */
async function startCameraCapture() {
  clearStartError();
  unlockAudio();

  // 1. Request iOS Motion / Orientation permission (must happen synchronously inside click handler!)
  try {
    if (
      typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission === 'function'
    ) {
      const perm = await DeviceOrientationEvent.requestPermission();
      if (perm !== 'granted') {
        showStartError('Pro 360° navádění potřebuji přístup k gyroskopu. Povol ho v Safari a zkus to znovu.');
        return;
      }
    }
  } catch (err) {
    showStartError('Nepodařilo se povolit gyroskop. Ujisti se, že aplikaci otevíráš přes HTTPS na telefonu.');
    return;
  }

  // 2. Open rear camera
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showStartError('Prohlížeč nepodporuje přístup ke kameře. Zkus Safari na iPhonu nebo Demo režim.');
    return;
  }

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 }
      }
    });
    videoEl.srcObject = mediaStream;
    await videoEl.play();
  } catch (err) {
    showStartError('Nepodařilo se spustit zadní kameru. Povol přístup ke kameře v nastavení Safari.');
    return;
  }

  isDemoMode = false;
  hasGyroSample = false;
  yawOffsetRad = null;
  window.addEventListener('deviceorientation', handleDeviceOrientation, true);

  videoEl.classList.remove('hidden');
  demoBgCanvas.classList.add('hidden');
  enterCaptureMode();
}

/**
 * Start Demo Mode (no camera or gyroscope required — drag to aim and test full 360° export)
 */
function startDemoCapture() {
  clearStartError();
  unlockAudio();
  isDemoMode = true;
  demoYaw = 0;
  demoPitch = 0;
  currentQuat = yawPitchToQuat(demoYaw, demoPitch);
  prevQuat = [...currentQuat];

  videoEl.classList.add('hidden');
  demoBgCanvas.classList.remove('hidden');
  enterCaptureMode();
}

function enterCaptureMode() {
  mode = 'capture';
  targets = generateSphereTargets();
  capturedShots = [];
  activeLockTarget = null;
  lockElapsedMs = 0;
  lastFrameMs = performance.now();

  startScreen.classList.add('hidden');
  resultScreen.classList.add('hidden');
  stitchScreen.classList.add('hidden');
  hudCanvas.classList.remove('hidden');
  captureUi.classList.remove('hidden');

  updateCaptureDockUI();
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(captureLoop);
}

function stopCameraStream() {
  window.removeEventListener('deviceorientation', handleDeviceOrientation, true);
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  videoEl.srcObject = null;
}

function updateCaptureDockUI() {
  const count = capturedShots.length;
  const total = targets.length;
  shotCountBadge.textContent = `${count}/${total}`;
  guidanceProgressFill.style.width = `${(count / total) * 100}%`;
  undoShotBtn.disabled = count === 0;
  finishCaptureBtn.disabled = count < 3;
}

function triggerShutterFlash() {
  shutterFlashEl.classList.add('flash-on');
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      shutterFlashEl.classList.remove('flash-on');
    });
  });
}

/**
 * Render a vivid procedural 360° alpine/studio environment for Demo Mode
 */
function renderDemoEnvironment(canvas, quat, vFovDeg) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const fwd = quatRotateVec(quat, [0, 0, -1]);
  const pitchNorm = Math.asin(Math.max(-1, Math.min(1, fwd[1]))) / (Math.PI * 0.5); // -1..1
  const yawDeg = (Math.atan2(fwd[0], -fwd[2]) * 180) / Math.PI;

  const horizonY = h * 0.5 + pitchNorm * h * 0.82;

  // Sky gradient
  const skyGrad = ctx.createLinearGradient(0, Math.min(0, horizonY - h), 0, Math.max(h, horizonY));
  skyGrad.addColorStop(0, '#0f2544');
  skyGrad.addColorStop(0.55, '#2b5f8c');
  skyGrad.addColorStop(1, '#e8b07b');
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, w, Math.max(0, Math.min(h, horizonY)));

  // Ground gradient
  if (horizonY < h) {
    const groundGrad = ctx.createLinearGradient(0, Math.max(0, horizonY), 0, h);
    groundGrad.addColorStop(0, '#2e3a2f');
    groundGrad.addColorStop(0.5, '#1d2520');
    groundGrad.addColorStop(1, '#101413');
    ctx.fillStyle = groundGrad;
    ctx.fillRect(0, Math.max(0, horizonY), w, h - Math.max(0, horizonY));
  }

  // Stylized mountain ridge along 360° yaw
  ctx.fillStyle = '#1b2633';
  ctx.beginPath();
  ctx.moveTo(0, h);
  for (let x = 0; x <= w; x += 12) {
    const colYaw = yawDeg + ((x - w * 0.5) / w) * vFovDeg;
    const rad = (colYaw * Math.PI) / 180;
    const ridge =
      Math.sin(rad * 3) * 34 +
      Math.cos(rad * 7 + 1.2) * 18 +
      Math.sin(rad * 13) * 8 +
      42;
    ctx.lineTo(x, horizonY - ridge);
  }
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();

  // Compass markers on horizon
  const labels = [
    { deg: 0, text: 'N • 0°' },
    { deg: 90, text: 'E • 90°' },
    { deg: 180, text: 'S • 180°' },
    { deg: -90, text: 'W • 270°' }
  ];
  ctx.fillStyle = 'rgba(255,255,255,0.65)';
  ctx.font = `600 ${Math.max(14, Math.round(w * 0.032))}px -apple-system, Inter, sans-serif`;
  ctx.textAlign = 'center';
  for (const l of labels) {
    let diff = ((l.deg - yawDeg + 540) % 360) - 180;
    if (Math.abs(diff) < 55) {
      const lx = w * 0.5 + (diff / (vFovDeg * 0.65)) * w;
      ctx.fillText(l.text, lx, horizonY - 12);
    }
  }
}

/**
 * Grab current frame from live video (or demo canvas) and store with exact quaternion
 */
function captureFrame(target) {
  const MAX_DIM = 960; // Ideal balance of sharp 4K sphere & low iOS RAM for 26 frames
  let srcW, srcH, srcEl;

  if (isDemoMode) {
    srcW = demoBgCanvas.width;
    srcH = demoBgCanvas.height;
    srcEl = demoBgCanvas;
  } else {
    srcW = videoEl.videoWidth || 1080;
    srcH = videoEl.videoHeight || 1920;
    srcEl = videoEl;
  }

  const scale = Math.min(1, MAX_DIM / Math.max(srcW, srcH));
  const gw = Math.max(1, Math.round(srcW * scale));
  const gh = Math.max(1, Math.round(srcH * scale));

  grabCanvas.width = gw;
  grabCanvas.height = gh;
  grabCtx.drawImage(srcEl, 0, 0, gw, gh);
  const imageData = grabCtx.getImageData(0, 0, gw, gh);

  if (target) {
    target.captured = true;
  }

  capturedShots.push({
    targetId: target ? target.id : null,
    imageData,
    width: gw,
    height: gh,
    quat: [...currentQuat],
    vFovDeg: DEFAULT_VFOV_DEG
  });

  triggerShutterFlash();
  playShutterSound();
  hapticCapture();

  activeLockTarget = null;
  lockElapsedMs = 0;
  updateCaptureDockUI();

  // Auto-finish when all 40 targets are captured
  if (targets.every((t) => t.captured)) {
    finishAndStitch();
  }
}

/**
 * Main 60 FPS AR guidance + auto-capture loop
 */
function captureLoop(nowMs) {
  if (mode !== 'capture') return;

  const dtMs = Math.min(100, Math.max(1, nowMs - lastFrameMs));
  lastFrameMs = nowMs;

  // Resize HUD canvas to match display pixels
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = Math.max(1, Math.floor(hudCanvas.clientWidth * dpr));
  const ch = Math.max(1, Math.floor(hudCanvas.clientHeight * dpr));
  if (hudCanvas.width !== cw || hudCanvas.height !== ch) {
    hudCanvas.width = cw;
    hudCanvas.height = ch;
  }

  if (isDemoMode) {
    if (demoBgCanvas.width !== cw || demoBgCanvas.height !== ch) {
      demoBgCanvas.width = cw;
      demoBgCanvas.height = ch;
    }
    currentQuat = yawPitchToQuat(demoYaw, demoPitch);
    renderDemoEnvironment(demoBgCanvas, currentQuat, DEFAULT_VFOV_DEG);
  }

  // Compute smoothed angular velocity for strict stillness check
  const deltaDeg = quatAngleDeg(prevQuat, currentQuat);
  const degPerSec = (deltaDeg / dtMs) * 1000;
  smoothedDegPerSec = smoothedDegPerSec * 0.55 + degPerSec * 0.45;
  const isSteady = smoothedDegPerSec < STEADY_DEG_PER_SEC && degPerSec < STEADY_DEG_PER_SEC * 1.4;
  prevQuat = [...currentQuat];

  // Camera forward vector in world space
  const cameraFwd = quatRotateVec(currentQuat, [0, 0, -1]);
  const nextTarget = selectNextTarget(targets, cameraFwd);

  // Check if camera is strictly inside ANY uncaptured target dot
  let aimedTarget = null;
  let minAng = LOCK_ANGLE_DEG;
  for (const t of targets) {
    if (t.captured) continue;
    const ang = angleBetweenDeg(cameraFwd, t.dir);
    if (ang < minAng) {
      minAng = ang;
      aimedTarget = t;
    }
  }

  if (aimedTarget && (isDemoMode || hasGyroSample)) {
    if (!activeLockTarget || activeLockTarget.id !== aimedTarget.id) {
      activeLockTarget = aimedTarget;
      lockElapsedMs = 0;
    }
    if (isSteady) {
      lockElapsedMs += dtMs;
    } else {
      // Immediately reset progress if phone is moving — must hold still inside the dot!
      lockElapsedMs = 0;
    }

    if (lockElapsedMs >= LOCK_HOLD_MS) {
      captureFrame(aimedTarget);
    }
  } else {
    activeLockTarget = null;
    lockElapsedMs = 0;
  }

  const lockProgress = activeLockTarget ? Math.min(1, lockElapsedMs / LOCK_HOLD_MS) : 0;

  // Render AR HUD
  const hudCtx = hudCanvas.getContext('2d');
  const targetLocalDir = renderArHud(hudCtx, cw, ch, {
    quat: currentQuat,
    targets,
    nextTarget: activeLockTarget || nextTarget,
    activeLockTarget,
    lockProgress,
    vFovDeg: DEFAULT_VFOV_DEG,
    timeMs: nowMs
  });

  // Update Czech guidance bar
  if (!isDemoMode && !hasGyroSample) {
    guidanceTitleEl.textContent = 'Čekám na signál gyroskopu…';
    guidanceSubEl.textContent = 'Pohni mírně telefonem';
  } else {
    const msg = computeGuidanceText(
      activeLockTarget || nextTarget,
      targetLocalDir,
      lockProgress,
      isSteady,
      capturedShots.length,
      Boolean(activeLockTarget)
    );
    guidanceTitleEl.textContent = msg.title;
    guidanceSubEl.textContent = `${msg.sub} • ${capturedShots.length} / ${targets.length}`;
  }

  rafId = requestAnimationFrame(captureLoop);
}

/**
 * Stitch captured shots -> 4096×2048 Equirectangular -> Inject GPano XMP -> Show 360° Viewer
 */
async function finishAndStitch() {
  if (capturedShots.length === 0 || mode === 'stitching') return;
  mode = 'stitching';
  cancelAnimationFrame(rafId);

  captureUi.classList.add('hidden');
  hudCanvas.classList.add('hidden');
  stitchScreen.classList.remove('hidden');
  stitchTitleEl.textContent = 'Skládám 360° sféru…';
  stitchSubEl.textContent = `Zpracovávám ${capturedShots.length} snímků do 4096 × 2048`;
  stitchBarFill.style.width = '0%';
  stitchPercentEl.textContent = '0 %';

  try {
    const equirectCanvas = await stitchEquirectangular(capturedShots, {
      outWidth: OUTPUT_WIDTH,
      outHeight: OUTPUT_HEIGHT,
      onProgress: (p) => {
        const pct = Math.round(p * 92);
        stitchBarFill.style.width = `${pct}%`;
        stitchPercentEl.textContent = `${pct} %`;
      }
    });

    stitchTitleEl.textContent = 'Vkládám 360° GPano metadata…';
    stitchSubEl.textContent = 'Připravuji reálný 360° JPEG pro Apple a Google Fotky';
    stitchBarFill.style.width = '96%';
    stitchPercentEl.textContent = '96 %';

    const rawBlob = await new Promise((resolve, reject) => {
      equirectCanvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Export JPEG selhal'))),
        'image/jpeg',
        0.92
      );
    });

    finalBlob = await injectGpanoIntoBlob(rawBlob, OUTPUT_WIDTH, OUTPUT_HEIGHT, 0);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    finalFilename = `WTQ360_${stamp}.jpg`;

    stitchBarFill.style.width = '100%';
    stitchPercentEl.textContent = '100 %';

    stopCameraStream();
    playCompleteChime();
    hapticSuccess();

    // Show interactive 360° preview
    stitchScreen.classList.add('hidden');
    resultScreen.classList.remove('hidden');
    resultDragHint.classList.remove('fade-out');
    mode = 'result';

    if (viewerInstance) viewerInstance.destroy();
    const autoGyro = !isDemoMode && hasGyroSample;
    viewerInstance = createViewer360(viewerCanvas, equirectCanvas, {
      initialGyro: autoGyro
    });
    updateGyroToggleBtn(autoGyro);

    // Fade out drag hint on first touch/drag
    const hideHint = () => resultDragHint.classList.add('fade-out');
    viewerCanvas.addEventListener('pointerdown', hideHint, { once: true });
    setTimeout(hideHint, 4200);
  } catch (err) {
    console.error(err);
    stitchScreen.classList.add('hidden');
    startScreen.classList.remove('hidden');
    showStartError('Skládání 360° fotky se nepodařilo. Zkus to prosím znovu.');
    mode = 'start';
  }
}

/**
 * Native iOS Share Sheet ("Uložit obrázek" -> Apple Photos with GPano XMP preserved)
 */
async function saveToPhotos() {
  if (!finalBlob) return;
  const file = new File([finalBlob], finalFilename, { type: 'image/jpeg' });

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        files: [file],
        title: 'WTQ 360° Fotka'
      });
      saveStatusNote.innerHTML =
        'Hotovo! Pokud jsi zvolil <strong>„Uložit obrázek“</strong>, fotka je v Apple Fotkách a Google Fotky ji při zálohování rozpoznají jako 360°.';
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return; // User dismissed Share Sheet
    }
  }

  // Fallback for desktop / unsupported browsers: direct download
  downloadJpg();
}

function downloadJpg() {
  if (!finalBlob) return;
  const url = URL.createObjectURL(finalBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = finalFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  saveStatusNote.innerHTML =
    'Soubor <strong>' + finalFilename + '</strong> byl stažen s 360° GPano metadaty.';
}

// Demo Mode drag controls on AR HUD canvas
hudCanvas.addEventListener('pointerdown', (e) => {
  if (!isDemoMode || mode !== 'capture') return;
  demoDragging = true;
  demoLastX = e.clientX;
  demoLastY = e.clientY;
  hudCanvas.setPointerCapture?.(e.pointerId);
});

hudCanvas.addEventListener('pointermove', (e) => {
  if (!isDemoMode || !demoDragging || mode !== 'capture') return;
  const dx = e.clientX - demoLastX;
  const dy = e.clientY - demoLastY;
  demoLastX = e.clientX;
  demoLastY = e.clientY;
  demoYaw = (demoYaw - dx * 0.28 + 360) % 360;
  demoPitch = Math.max(-86, Math.min(86, demoPitch + dy * 0.28));
});

hudCanvas.addEventListener('pointerup', () => {
  demoDragging = false;
});

// Button Event Wiring
startCameraBtn.addEventListener('click', startCameraCapture);
startDemoBtn.addEventListener('click', startDemoCapture);

undoShotBtn.addEventListener('click', () => {
  if (capturedShots.length === 0) return;
  hapticLight();
  const last = capturedShots.pop();
  if (last && last.targetId !== null) {
    const t = targets.find((x) => x.id === last.targetId);
    if (t) t.captured = false;
  }
  updateCaptureDockUI();
});

manualCaptureBtn.addEventListener('click', () => {
  if (mode !== 'capture') return;
  const fwd = quatRotateVec(currentQuat, [0, 0, -1]);
  const nearest = selectNextTarget(targets, fwd);
  const matched =
    nearest && angleBetweenDeg(fwd, nearest.dir) < 22 ? nearest : null;
  captureFrame(matched);
});

finishCaptureBtn.addEventListener('click', () => {
  if (capturedShots.length >= 3) {
    hapticLight();
    finishAndStitch();
  }
});

resetCaptureBtn.addEventListener('click', () => {
  hapticLight();
  targets = generateSphereTargets();
  capturedShots = [];
  activeLockTarget = null;
  lockElapsedMs = 0;
  if (hasGyroSample) {
    yawOffsetRad = extractYawRad(rawQuat);
  }
  updateCaptureDockUI();
});

function updateGyroToggleBtn(enabled) {
  toggleGyroViewerBtn.setAttribute('aria-pressed', String(enabled));
  toggleGyroViewerBtn.classList.toggle('btn-glass-active', enabled);
  toggleGyroViewerBtn.textContent = enabled ? '🧭 Gyro ZAP' : '🧭 Gyro';
}

toggleGyroViewerBtn.addEventListener('click', async () => {
  if (!viewerInstance) return;
  hapticLight();
  const next = !viewerInstance.isGyroEnabled();
  const actual = await viewerInstance.setGyroEnabled(next);
  updateGyroToggleBtn(actual);
});

savePhotosBtn.addEventListener('click', () => {
  hapticLight();
  saveToPhotos();
});
downloadJpgBtn.addEventListener('click', () => {
  hapticLight();
  downloadJpg();
});

newPhotoBtn.addEventListener('click', () => {
  hapticLight();
  if (viewerInstance) {
    viewerInstance.destroy();
    viewerInstance = null;
  }
  finalBlob = null;
  resultScreen.classList.add('hidden');
  startScreen.classList.remove('hidden');
  mode = 'start';
});
