/**
 * Gyroscope-based Equirectangular 360° Sphere Stitcher
 * Projects captured camera frames (with quaternion orientations) onto a 2:1
 * equirectangular canvas (default 4096×2048) using strip-based memory-safe
 * accumulation with smooth radial/edge feathering and bilinear sampling.
 */

import { quatConjugate, quatToMat3 } from './math3d.js';

/**
 * Prepare a captured frame entry for fast inverse projection.
 * @param {object} shot - { imageData, width, height, quat, vFovDeg }
 */
function prepareShot(shot) {
  const { width, height, quat, vFovDeg = 68 } = shot;
  // World-to-camera rotation matrix = mat3(conjugate(q_cam_to_world))
  const m = quatToMat3(quatConjugate(quat));
  const vFovRad = (vFovDeg * Math.PI) / 180;
  const fy = (height * 0.5) / Math.tan(vFovRad * 0.5);
  const fx = fy; // square pixels
  const cx = width * 0.5;
  const cy = height * 0.5;

  // Maximum tan angle from optical center for quick reject
  const maxTanX = (cx + 2) / fx;
  const maxTanY = (cy + 2) / fy;
  const cosHalfDiag = 1 / Math.hypot(1, maxTanX, maxTanY);

  // Camera forward vector in world space = row 2 of m negated: -(m[6], m[7], m[8])
  const fwdX = -m[6];
  const fwdY = -m[7];
  const fwdZ = -m[8];

  return {
    data: shot.imageData.data,
    width,
    height,
    m,
    fx,
    fy,
    cx,
    cy,
    cosMin: cosHalfDiag - 0.02,
    fwdX,
    fwdY,
    fwdZ
  };
}

/**
 * Stitch captured shots into a 2:1 equirectangular canvas.
 * Processes in horizontal strips so iOS Safari memory usage stays low and UI remains responsive.
 *
 * @param {Array} shots - Array of { imageData, width, height, quat, vFovDeg }
 * @param {object} options - { outWidth, outHeight, onProgress }
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function stitchEquirectangular(shots, options = {}) {
  const outWidth = options.outWidth || 4096;
  const outHeight = options.outHeight || 2048;
  const onProgress = options.onProgress || (() => {});

  const canvas = document.createElement('canvas');
  canvas.width = outWidth;
  canvas.height = outHeight;
  const ctx = canvas.getContext('2d');

  const prepared = shots.map(prepareShot);

  // Precompute longitude sin/cos table for all columns
  const sinLon = new Float32Array(outWidth);
  const cosLon = new Float32Array(outWidth);
  for (let x = 0; x < outWidth; x++) {
    const u = (x + 0.5) / outWidth;
    const lon = (u - 0.5) * Math.PI * 2;
    sinLon[x] = Math.sin(lon);
    cosLon[x] = Math.cos(lon);
  }

  // Process in horizontal strips of 128 rows (4096 * 128 * 4 * 4 = 8 MB peak float buffer)
  const STRIP_ROWS = 128;
  const stripPixels = outWidth * STRIP_ROWS;
  const accR = new Float32Array(stripPixels);
  const accG = new Float32Array(stripPixels);
  const accB = new Float32Array(stripPixels);
  const accW = new Float32Array(stripPixels);

  const numStrips = Math.ceil(outHeight / STRIP_ROWS);

  for (let s = 0; s < numStrips; s++) {
    const yStart = s * STRIP_ROWS;
    const rows = Math.min(STRIP_ROWS, outHeight - yStart);
    const count = outWidth * rows;

    accR.fill(0, 0, count);
    accG.fill(0, 0, count);
    accB.fill(0, 0, count);
    accW.fill(0, 0, count);

    for (let ry = 0; ry < rows; ry++) {
      const y = yStart + ry;
      const v = (y + 0.5) / outHeight;
      const lat = (0.5 - v) * Math.PI;
      const sinLat = Math.sin(lat);
      const cosLat = Math.cos(lat);
      const rowOffset = ry * outWidth;

      for (let i = 0; i < prepared.length; i++) {
        const sh = prepared[i];
        const m = sh.m;
        const m0 = m[0], m1 = m[1], m2 = m[2];
        const m3 = m[3], m4 = m[4], m5 = m[5];
        const m6 = m[6], m7 = m[7], m8 = m[8];
        const fx = sh.fx, fy = sh.fy, cx = sh.cx, cy = sh.cy;
        const sw = sh.width, shH = sh.height;
        const maxX = sw - 1.001, maxY = shH - 1.001;
        const sData = sh.data;
        const cosMin = sh.cosMin;
        const fwdX = sh.fwdX, fwdY = sh.fwdY, fwdZ = sh.fwdZ;

        // Quick latitude cull: max possible dot(ray, fwd) for this row
        const maxDotRow = Math.abs(sinLat * fwdY) + cosLat * Math.hypot(fwdX, fwdZ);
        if (maxDotRow < cosMin) continue;

        const m1s = m1 * sinLat;
        const m4s = m4 * sinLat;
        const m7s = m7 * sinLat;

        for (let x = 0; x < outWidth; x++) {
          const dx = cosLat * sinLon[x];
          const dz = -cosLat * cosLon[x];

          // Fast frustum cone check
          const dot = dx * fwdX + sinLat * fwdY + dz * fwdZ;
          if (dot < cosMin) continue;

          const camZ = m6 * dx + m7s + m8 * dz;
          if (camZ >= -0.05) continue;

          const invNegZ = -1 / camZ;
          const camX = m0 * dx + m1s + m2 * dz;
          const camY = m3 * dx + m4s + m5 * dz;

          const px = cx + fx * camX * invNegZ;
          if (px < 0 || px >= maxX) continue;

          const py = cy - fy * camY * invNegZ;
          if (py < 0 || py >= maxY) continue;

          // Smooth feathering weight: 0 at image edges, strongest near optical center
          const nx = Math.abs((px - cx) / cx); // 0..1
          const ny = Math.abs((py - cy) / cy); // 0..1
          const edge = Math.max(0, 1 - Math.max(nx, ny));
          // Smoothstep + center preference so overlaps blend cleanly
          const smoothEdge = edge * edge * (3 - 2 * edge);
          const centerPref = dot * dot * dot * dot;
          const w = smoothEdge * centerPref + 1e-5;

          // Bilinear sample
          const x0 = px | 0;
          const y0 = py | 0;
          const tx = px - x0;
          const ty = py - y0;
          const itx = 1 - tx;
          const ity = 1 - ty;

          const i00 = (y0 * sw + x0) * 4;
          const i10 = i00 + 4;
          const i01 = i00 + sw * 4;
          const i11 = i01 + 4;

          const w00 = itx * ity;
          const w10 = tx * ity;
          const w01 = itx * ty;
          const w11 = tx * ty;

          const r = sData[i00] * w00 + sData[i10] * w10 + sData[i01] * w01 + sData[i11] * w11;
          const g = sData[i00 + 1] * w00 + sData[i10 + 1] * w10 + sData[i01 + 1] * w01 + sData[i11 + 1] * w11;
          const b = sData[i00 + 2] * w00 + sData[i10 + 2] * w10 + sData[i01 + 2] * w01 + sData[i11 + 2] * w11;

          const idx = rowOffset + x;
          accR[idx] += r * w;
          accG[idx] += g * w;
          accB[idx] += b * w;
          accW[idx] += w;
        }
      }
    }

    // Write strip to output ImageData
    const imgData = ctx.createImageData(outWidth, rows);
    const dst = imgData.data;
    for (let ry = 0; ry < rows; ry++) {
      const y = yStart + ry;
      const v = y / outHeight;
      // Subtle ambient gradient for any uncaptured gaps (sky/ground tones)
      const bgR = Math.round(14 + (1 - Math.abs(v - 0.5) * 2) * 10);
      const bgG = Math.round(16 + (1 - Math.abs(v - 0.5) * 2) * 12);
      const bgB = Math.round(22 + (1 - Math.abs(v - 0.5) * 2) * 16);

      const rowOffset = ry * outWidth;
      for (let x = 0; x < outWidth; x++) {
        const idx = rowOffset + x;
        const p = idx * 4;
        const w = accW[idx];
        if (w > 0) {
          const invW = 1 / w;
          dst[p] = Math.min(255, Math.max(0, (accR[idx] * invW + 0.5) | 0));
          dst[p + 1] = Math.min(255, Math.max(0, (accG[idx] * invW + 0.5) | 0));
          dst[p + 2] = Math.min(255, Math.max(0, (accB[idx] * invW + 0.5) | 0));
        } else {
          dst[p] = bgR;
          dst[p + 1] = bgG;
          dst[p + 2] = bgB;
        }
        dst[p + 3] = 255;
      }
    }

    ctx.putImageData(imgData, 0, yStart);
    onProgress((s + 1) / numStrips);

    // Yield to browser so progress bar repaints smoothly on iPhone
    await new Promise((r) => setTimeout(r, 0));
  }

  return canvas;
}
