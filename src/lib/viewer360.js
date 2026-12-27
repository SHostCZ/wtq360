/**
 * Lightweight 60 FPS WebGL 360° Equirectangular Interactive Viewer
 * Supports touch drag, mouse drag, inertial damping, and pinch/wheel FOV zoom.
 */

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
uniform float uYaw;
uniform float uPitch;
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

  // Pitch around X
  float cp = cos(uPitch), sp = sin(uPitch);
  vec3 pDir = vec3(
    dir.x,
    dir.y * cp - dir.z * sp,
    dir.y * sp + dir.z * cp
  );

  // Yaw around Y (+yaw looks right -> rotate by -yaw)
  float cy = cos(-uYaw), sy = sin(-uYaw);
  vec3 wDir = vec3(
    pDir.x * cy + pDir.z * sy,
    pDir.y,
    -pDir.x * sy + pDir.z * cy
  );

  float lon = atan(wDir.x, -wDir.z); // -PI..PI
  float lat = asin(clamp(wDir.y, -1.0, 1.0)); // -PI/2..PI/2

  vec2 uv = vec2(lon / (2.0 * PI) + 0.5, 0.5 - lat / PI);
  gl_FragColor = texture2D(uTex, uv);
}
`;

export function createViewer360(canvas, sourceCanvasOrImg) {
  const gl = canvas.getContext('webgl', { antialias: true, preserveDrawingBuffer: false });
  if (!gl) {
    // Fallback: draw flat 2:1 image
    const ctx = canvas.getContext('2d');
    if (ctx) {
      canvas.width = canvas.clientWidth * devicePixelRatio;
      canvas.height = canvas.clientHeight * devicePixelRatio;
      ctx.drawImage(sourceCanvasOrImg, 0, 0, canvas.width, canvas.height);
    }
    return { destroy() {} };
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

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvasOrImg);

  const uYaw = gl.getUniformLocation(prog, 'uYaw');
  const uPitch = gl.getUniformLocation(prog, 'uPitch');
  const uAspect = gl.getUniformLocation(prog, 'uAspect');
  const uTanHalfFov = gl.getUniformLocation(prog, 'uTanHalfFov');

  let yaw = 0;
  let pitch = 0;
  let fov = 78;
  let velYaw = 0.0025; // gentle auto-pan until user interacts
  let velPitch = 0;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let rafId = 0;
  let destroyed = false;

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

    const scale = (fov * Math.PI) / 180 / Math.max(canvas.clientHeight, 300);
    velYaw = -dx * scale;
    velPitch = dy * scale;
    yaw += velYaw;
    pitch = Math.max(-Math.PI * 0.48, Math.min(Math.PI * 0.48, pitch + velPitch));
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

    if (!dragging) {
      yaw += velYaw;
      pitch = Math.max(-Math.PI * 0.48, Math.min(Math.PI * 0.48, pitch + velPitch));
      velYaw *= 0.94;
      velPitch *= 0.92;
      if (Math.abs(velYaw) < 0.0004 && Math.abs(velPitch) < 0.0004) {
        velYaw = 0.0012; // subtle idle orbit
      }
    }

    gl.useProgram(prog);
    gl.uniform1f(uYaw, yaw);
    gl.uniform1f(uPitch, pitch);
    gl.uniform1f(uAspect, canvas.width / Math.max(1, canvas.height));
    gl.uniform1f(uTanHalfFov, Math.tan((fov * Math.PI) / 360));
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    rafId = requestAnimationFrame(render);
  }

  rafId = requestAnimationFrame(render);

  return {
    destroy() {
      destroyed = true;
      cancelAnimationFrame(rafId);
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
