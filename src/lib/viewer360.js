/**
 * Lightweight 60 FPS WebGL 360° Equirectangular Interactive Viewer
 * Supports both touch/mouse drag AND live gyroscope look-around (Google Photos style).
 */

import {
  deviceOrientationToQuat,
  yawPitchToQuat,
  quatToMat3,
  quatMultiply,
  quatFromAxisAngle,
  extractYawRad,
  applyYawOffset
} from './math3d.js';

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform mat3 uRot;
uniform float uAspect;
uniform float uTanHalfFov;

const float PI = 3.14159265359;

void main() {
  // Camera ray in local space (+X right, +Y up, -Z forward)
  vec3 dir = normalize(vec3(
    vUv.x * uAspect * uTanHalfFov,
    vUv.y * uTanHalfFov,
    -1.0
  ));

  // Rotate local camera ray into world space via 3x3 rotation matrix
  vec3 wDir = normalize(uRot * dir);

  float lon = atan(wDir.x, -wDir.z); // -PI..PI
  float lat = asin(clamp(wDir.y, -1.0, 1.0)); // -PI/2..PI/2

  vec2 uv = vec2(lon / (2.0 * PI) + 0.5, 0.5 - lat / PI);
  gl_FragColor = texture2D(uTex, uv);
}
`;

function getScreenAngle() {
  if (screen.orientation && typeof screen.orientation.angle === 'number') {
    return screen.orientation.angle;
  }
  return typeof window.orientation === 'number' ? window.orientation : 0;
}

/**
 * Transpose a row-major 3x3 matrix to column-major for WebGL uniformMatrix3fv (transpose=false).
 */
function toColMajorMat3(m) {
  return new Float32Array([
    m[0], m[3], m[6],
    m[1], m[4], m[7],
    m[2], m[5], m[8]
  ]);
}

export function createViewer360(canvas, sourceCanvasOrImg, options = {}) {
  const gl = canvas.getContext('webgl', { antialias: true, preserveDrawingBuffer: false });
  if (!gl) {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      canvas.width = canvas.clientWidth * devicePixelRatio;
      canvas.height = canvas.clientHeight * devicePixelRatio;
      ctx.drawImage(sourceCanvasOrImg, 0, 0, canvas.width, canvas.height);
    }
    return {
      setGyroEnabled() {},
      isGyroEnabled() { return false; },
      destroy() {}
    };
  }

  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    return sh;
  }

  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, VERT_SRC));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, FRAG_SRC));
  gl.linkProgram(prog);
  gl.useProgram(prog);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW
  );

  const posLoc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

  const isVideoSource =
    typeof HTMLVideoElement !== 'undefined' && sourceCanvasOrImg instanceof HTMLVideoElement;

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  if (!isVideoSource) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvasOrImg);
  } else {
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([14, 16, 22, 255])
    );
  }

  const uRot = gl.getUniformLocation(prog, 'uRot');
  const uAspect = gl.getUniformLocation(prog, 'uAspect');
  const uTanHalfFov = gl.getUniformLocation(prog, 'uTanHalfFov');

  let yawDeg = 0;
  let pitchDeg = 0;
  let fov = 78;
  let velYaw = 0.14; // gentle idle pan when gyro is off
  let velPitch = 0;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let rafId = 0;
  let destroyed = false;

  // Gyroscope look-around state
  let gyroEnabled = false;
  let gyroQuat = [0, 0, 0, 1];
  let gyroYawOffsetRad = null;
  let gyroTouchYawRad = 0;
  let hasGyroData = false;

  function onDeviceOrientation(e) {
    if (e.alpha === null || e.beta === null || e.gamma === null) return;
    const q = deviceOrientationToQuat(e.alpha, e.beta, e.gamma, getScreenAngle());
    if (gyroYawOffsetRad === null) {
      gyroYawOffsetRad = extractYawRad(q);
    }
    gyroQuat = applyYawOffset(q, gyroYawOffsetRad);
    hasGyroData = true;
  }

  async function setGyroEnabled(enable) {
    if (enable === gyroEnabled) return gyroEnabled;
    if (enable) {
      try {
        if (
          typeof DeviceOrientationEvent !== 'undefined' &&
          typeof DeviceOrientationEvent.requestPermission === 'function'
        ) {
          const perm = await DeviceOrientationEvent.requestPermission();
          if (perm !== 'granted') return false;
        }
      } catch {
        return false;
      }
      gyroYawOffsetRad = null;
      gyroTouchYawRad = -(yawDeg * Math.PI) / 180;
      hasGyroData = false;
      window.addEventListener('deviceorientation', onDeviceOrientation, true);
      gyroEnabled = true;
      velYaw = 0;
      velPitch = 0;
    } else {
      window.removeEventListener('deviceorientation', onDeviceOrientation, true);
      gyroEnabled = false;
    }
    return gyroEnabled;
  }

  if (options.initialGyro) {
    setGyroEnabled(true);
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  }

  function onPointerDown(e) {
    dragging = true;
    velYaw = 0;
    velPitch = 0;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture?.(e.pointerId);
  }

  function onPointerMove(e) {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;

    const degPerPx = fov / Math.max(canvas.clientHeight, 300);
    if (gyroEnabled && hasGyroData) {
      // Allow horizontal finger spin on top of live gyro orientation
      gyroTouchYawRad += (dx * degPerPx * Math.PI) / 180;
    } else {
      velYaw = -dx * degPerPx;
      velPitch = dy * degPerPx;
      yawDeg += velYaw;
      pitchDeg = Math.max(-86, Math.min(86, pitchDeg + velPitch));
    }
  }

  function onPointerUp() {
    dragging = false;
  }

  function onWheel(e) {
    e.preventDefault();
    fov = Math.max(45, Math.min(105, fov + e.deltaY * 0.04));
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  function render() {
    if (destroyed) return;
    resize();

    let viewQuat;
    if (gyroEnabled && hasGyroData) {
      const qTouch = quatFromAxisAngle(0, 1, 0, gyroTouchYawRad);
      viewQuat = quatMultiply(qTouch, gyroQuat);
    } else {
      if (!dragging) {
        yawDeg += velYaw;
        pitchDeg = Math.max(-86, Math.min(86, pitchDeg + velPitch));
        velYaw *= 0.94;
        velPitch *= 0.92;
        if (Math.abs(velYaw) < 0.025 && Math.abs(velPitch) < 0.025) {
          velYaw = 0.07; // subtle idle orbit
        }
      }
      viewQuat = yawPitchToQuat(yawDeg, pitchDeg);
    }

    const rotMat = toColMajorMat3(quatToMat3(viewQuat));

    if (isVideoSource && sourceCanvasOrImg.readyState >= 2) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvasOrImg);
    }

    gl.useProgram(prog);
    gl.uniformMatrix3fv(uRot, false, rotMat);
    gl.uniform1f(uAspect, canvas.width / Math.max(1, canvas.height));
    gl.uniform1f(uTanHalfFov, Math.tan((fov * Math.PI) / 360));
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    rafId = requestAnimationFrame(render);
  }

  rafId = requestAnimationFrame(render);

  return {
    setGyroEnabled,
    isGyroEnabled() {
      return gyroEnabled;
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener('deviceorientation', onDeviceOrientation, true);
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      gl.deleteTexture(tex);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
    }
  };
}
