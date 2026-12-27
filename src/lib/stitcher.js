/**
 * Anti-Ghosting 360° Equirectangular Stitcher for WTQ 360
 *
 * Three-stage client-side pipeline (fast & memory-safe on iOS Safari):
 * 1. Coarse-to-fine image-based orientation refinement (corrects 1–4° gyro/compass drift
 *    using overlapping pixel brightness against an incremental low-res reference sphere).
 * 2. Gentle RGB exposure/gain compensation across overlapping shots.
 * 3. Sharp Top-2 Voronoi seam rendering (uses 100% single best photo away from seams to
 *    eliminate ghosting, with a narrow smooth cross-fade right along the seam).
 */

import {
  quatConjugate,
  quatToMat3,
  quatFromAxisAngle,
  quatMultiply,
  quatNormalize,
  quatRotateVec
} from './math3d.js';

const DEG2RAD = Math.PI / 180;

/**
 * Prepare a captured frame entry for fast inverse projection.
 */
function prepareShot(shot, quatOverride = null, gain = [1, 1, 1]) {
  const { width, height, vFovDeg = 70 } = shot;
  const quat = quatOverride || shot.quat;
  const m = quatToMat3(quatConjugate(quat));
  const vFovRad = vFovDeg * DEG2RAD;
  const fy = (height * 0.5) / Math.tan(vFovRad * 0.5);
  const fx = fy;
  const cx = width * 0.5;
  const cy = height * 0.5;

  const maxTanX = (cx + 2) / fx;
  const maxTanY = (cy + 2) / fy;
  const cosHalfDiag = 1 / Math.hypot(1, maxTanX, maxTanY);

  return {
    data: shot.imageData.data,
    width,
    height,
    quat,
    m,
    fx,
    fy,
    cx,
    cy,
    cosMin: cosHalfDiag - 0.02,
    fwdX: -m[6],
    fwdY: -m[7],
    fwdZ: -m[8],
    gainR: gain[0],
    gainG: gain[1],
    gainB: gain[2]
  };
}

/**
 * Apply small local-camera-space pitch (around local X) and yaw (around local Y) correction.
 */
function applyLocalDeltaQuat(quat, dYawDeg, dPitchDeg) {
  if (dYawDeg === 0 && dPitchDeg === 0) return quat;
  const qYaw = quatFromAxisAngle(0, 1, 0, -dYawDeg * DEG2RAD);
  const qPitch = quatFromAxisAngle(1, 0, 0, dPitchDeg * DEG2RAD);
  const qDelta = quatMultiply(qYaw, qPitch);
  return quatNormalize(quatMultiply(quat, qDelta));
}

/**
 * Sample luma & RGB from a low-res reference sphere (REF_W × REF_H) at world unit ray d.
 */
function sampleRefSphere(refR, refG, refB, refW, W, H, dx, dy, dz) {
  const lon = Math.atan2(dx, -dz); // -PI..PI
  const lat = Math.asin(Math.max(-1, Math.min(1, dy))); // -PI/2..PI/2
  let x = Math.floor((lon / (Math.PI * 2) + 0.5) * W) % W;
  if (x < 0) x += W;
  const y = Math.max(0, Math.min(H - 1, Math.floor((0.5 - lat / Math.PI) * H)));
  const idx = y * W + x;
  if (refW[idx] <= 0) return null;
  const inv = 1 / refW[idx];
  return [refR[idx] * inv, refG[idx] * inv, refB[idx] * inv];
}

/**
 * Stamp a prepared shot into the low-res reference sphere for subsequent alignment & gain estimation.
 */
function stampIntoRefSphere(sh, refR, refG, refB, refW, W, H) {
  const m = sh.m;
  const data = sh.data;
  const sw = sh.width;
  const shH = sh.height;

  for (let y = 0; y < H; y++) {
    const lat = (0.5 - (y + 0.5) / H) * Math.PI;
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);
    const maxDotRow = Math.abs(sinLat * sh.fwdY) + cosLat * Math.hypot(sh.fwdX, sh.fwdZ);
    if (maxDotRow < sh.cosMin) continue;

    for (let x = 0; x < W; x++) {
      const lon = ((x + 0.5) / W - 0.5) * Math.PI * 2;
      const dx = cosLat * Math.sin(lon);
      const dz = -cosLat * Math.cos(lon);
      const dot = dx * sh.fwdX + sinLat * sh.fwdY + dz * sh.fwdZ;
      if (dot < sh.cosMin) continue;

      const camZ = m[6] * dx + m[7] * sinLat + m[8] * dz;
      if (camZ >= -0.05) continue;
      const invZ = -1 / camZ;
      const camX = m[0] * dx + m[1] * sinLat + m[2] * dz;
      const camY = m[3] * dx + m[4] * sinLat + m[5] * dz;

      const px = sh.cx + sh.fx * camX * invZ;
      const py = sh.cy - sh.fy * camY * invZ;
      if (px < 1 || px >= sw - 2 || py < 1 || py >= shH - 2) continue;

      const idxSrc = ((py | 0) * sw + (px | 0)) * 4;
      const idxRef = y * W + x;
      refR[idxRef] += data[idxSrc] * sh.gainR;
      refG[idxRef] += data[idxSrc + 1] * sh.gainG;
      refB[idxRef] += data[idxSrc + 2] * sh.gainB;
      refW[idxRef] += 1;
    }
  }
}

/**
 * Extract a sparse 9×9 grid of local camera rays + RGB samples from a shot for fast alignment.
 */
function extractShotSamples(shot) {
  const { width, height, vFovDeg = 70 } = shot;
  const data = shot.imageData.data;
  const fy = (height * 0.5) / Math.tan((vFovDeg * DEG2RAD) * 0.5);
  const fx = fy;
  const cx = width * 0.5;
  const cy = height * 0.5;

  const samples = [];
  const GRID = 9;
  for (let gy = 0; gy < GRID; gy++) {
    const py = Math.round(((gy + 0.5) / GRID) * height * 0.88 + height * 0.06);
    for (let gx = 0; gx < GRID; gx++) {
      const px = Math.round(((gx + 0.5) / GRID) * width * 0.88 + width * 0.06);
      const nx = (px - cx) / fx;
      const ny = (cy - py) / fy;
      const invLen = 1 / Math.hypot(nx, ny, 1);
      const p = (py * width + px) * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      samples.push({
        localDir: [nx * invLen, ny * invLen, -invLen],
        r,
        g,
        b,
        luma
      });
    }
  }
  return samples;
}

/**
 * Stage 1 & 2: Refine each shot's orientation against already-placed shots and balance exposure.
 */
function refineAlignmentAndExposure(shots) {
  const REF_W = 256;
  const REF_H = 128;
  const refR = new Float32Array(REF_W * REF_H);
  const refG = new Float32Array(REF_W * REF_H);
  const refB = new Float32Array(REF_W * REF_H);
  const refW = new Float32Array(REF_W * REF_H);

  const prepared = [];

  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i];
    if (i === 0) {
      const p0 = prepareShot(shot, shot.quat, [1, 1, 1]);
      stampIntoRefSphere(p0, refR, refG, refB, refW, REF_W, REF_H);
      prepared.push(p0);
      continue;
    }

    const samples = extractShotSamples(shot);

    const evalCandidate = (dYaw, dPitch) => {
      const qCand = applyLocalDeltaQuat(shot.quat, dYaw, dPitch);
      let diffSum = 0;
      let refLumaSum = 0;
      let srcLumaSum = 0;
      let count = 0;

      // First pass: estimate quick exposure ratio so brightness differences don't confuse alignment
      const pairs = [];
      for (let k = 0; k < samples.length; k++) {
        const s = samples[k];
        const wd = quatRotateVec(qCand, s.localDir);
        const ref = sampleRefSphere(refR, refG, refB, refW, REF_W, REF_H, wd[0], wd[1], wd[2]);
        if (!ref) continue;
        const refL = 0.299 * ref[0] + 0.587 * ref[1] + 0.114 * ref[2];
        refLumaSum += refL;
        srcLumaSum += s.luma;
        pairs.push(s.luma, refL);
        count++;
      }

      if (count < 8) return { cost: Infinity, count };

      const gainEst = Math.max(0.75, Math.min(1.33, (refLumaSum + 1) / (srcLumaSum + 1)));
      for (let j = 0; j < pairs.length; j += 2) {
        diffSum += Math.abs(pairs[j] * gainEst - pairs[j + 1]);
      }

      // Gentle prior toward 0° so blank walls/sky never drift away from gyro
      const prior = (dYaw * dYaw + dPitch * dPitch) * 0.45;
      return { cost: diffSum / count + prior, count };
    };

    // Coarse search: ±3.6° in 1.2° steps
    let bestYaw = 0;
    let bestPitch = 0;
    let bestCost = evalCandidate(0, 0).cost;

    if (Number.isFinite(bestCost)) {
      for (let dy = -3.6; dy <= 3.61; dy += 1.2) {
        for (let dp = -3.6; dp <= 3.61; dp += 1.2) {
          if (Math.abs(dy) < 0.01 && Math.abs(dp) < 0.01) continue;
          const res = evalCandidate(dy, dp);
          if (res.cost < bestCost) {
            bestCost = res.cost;
            bestYaw = dy;
            bestPitch = dp;
          }
        }
      }

      // Fine search: ±0.9° around coarse optimum in 0.3° steps
      const cYaw = bestYaw;
      const cPitch = bestPitch;
      for (let dy = -0.9; dy <= 0.91; dy += 0.3) {
        for (let dp = -0.9; dp <= 0.91; dp += 0.3) {
          const res = evalCandidate(cYaw + dy, cPitch + dp);
          if (res.cost < bestCost) {
            bestCost = res.cost;
            bestYaw = cYaw + dy;
            bestPitch = cPitch + dp;
          }
        }
      }
    }

    const qRefined = applyLocalDeltaQuat(shot.quat, bestYaw, bestPitch);

    // Estimate gentle RGB exposure gain in the aligned overlap
    let sumRefR = 0, sumRefG = 0, sumRefB = 0;
    let sumSrcR = 0, sumSrcG = 0, sumSrcB = 0;
    let overlapN = 0;
    for (let k = 0; k < samples.length; k++) {
      const s = samples[k];
      const wd = quatRotateVec(qRefined, s.localDir);
      const ref = sampleRefSphere(refR, refG, refB, refW, REF_W, REF_H, wd[0], wd[1], wd[2]);
      if (!ref) continue;
      sumRefR += ref[0];
      sumRefG += ref[1];
      sumRefB += ref[2];
      sumSrcR += s.r;
      sumSrcG += s.g;
      sumSrcB += s.b;
      overlapN++;
    }

    let gain = [1, 1, 1];
    if (overlapN >= 8) {
      const clampGain = (num, den) => {
        const raw = (num + 12) / (den + 12);
        // Blend 65% toward matched gain and clamp conservatively so colors stay natural
        const damped = 1 + (raw - 1) * 0.65;
        return Math.max(0.82, Math.min(1.22, damped));
      };
      gain = [
        clampGain(sumRefR, sumSrcR),
        clampGain(sumRefG, sumSrcG),
        clampGain(sumRefB, sumSrcB)
      ];
    }

    const pShot = prepareShot(shot, qRefined, gain);
    stampIntoRefSphere(pShot, refR, refG, refB, refW, REF_W, REF_H);
    prepared.push(pShot);
  }

  return prepared;
}

/**
 * Stitch captured shots into a sharp 2:1 equirectangular canvas with minimal ghosting.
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

  // Stage 1 & 2: Fine image alignment + exposure balancing
  const prepared = refineAlignmentAndExposure(shots);
  onProgress(0.08);
  await new Promise((r) => setTimeout(r, 0));

  // Precompute longitude sin/cos table
  const sinLon = new Float32Array(outWidth);
  const cosLon = new Float32Array(outWidth);
  for (let x = 0; x < outWidth; x++) {
    const u = (x + 0.5) / outWidth;
    const lon = (u - 0.5) * Math.PI * 2;
    sinLon[x] = Math.sin(lon);
    cosLon[x] = Math.cos(lon);
  }

  // Stage 3: Strip-based Top-2 Voronoi seam rendering (eliminates multi-shot ghosting!)
  const STRIP_ROWS = 128;
  const stripPixels = outWidth * STRIP_ROWS;

  // Best shot buffers
  const b1Score = new Float32Array(stripPixels);
  const b1R = new Float32Array(stripPixels);
  const b1G = new Float32Array(stripPixels);
  const b1B = new Float32Array(stripPixels);

  // Second-best shot buffers (used ONLY along narrow seam boundary)
  const b2Score = new Float32Array(stripPixels);
  const b2R = new Float32Array(stripPixels);
  const b2G = new Float32Array(stripPixels);
  const b2B = new Float32Array(stripPixels);

  const numStrips = Math.ceil(outHeight / STRIP_ROWS);
  // Narrow seam threshold: only blend when 2nd-best shot is >= 74% as centered as best shot
  const SEAM_THRESHOLD = 0.74;
  const INV_SEAM_SPAN = 1 / (1 - SEAM_THRESHOLD);

  for (let s = 0; s < numStrips; s++) {
    const yStart = s * STRIP_ROWS;
    const rows = Math.min(STRIP_ROWS, outHeight - yStart);
    const count = outWidth * rows;

    b1Score.fill(0, 0, count);
    b2Score.fill(0, 0, count);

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
        const gainR = sh.gainR, gainG = sh.gainG, gainB = sh.gainB;

        const maxDotRow = Math.abs(sinLat * fwdY) + cosLat * Math.hypot(fwdX, fwdZ);
        if (maxDotRow < cosMin) continue;

        const m1s = m1 * sinLat;
        const m4s = m4 * sinLat;
        const m7s = m7 * sinLat;

        for (let x = 0; x < outWidth; x++) {
          const dx = cosLat * sinLon[x];
          const dz = -cosLat * cosLon[x];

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

          // Center-preference score: highest at optical center, 0 at image border
          const nx = Math.abs((px - cx) / cx);
          const ny = Math.abs((py - cy) / cy);
          const edge = Math.max(0, 1 - Math.max(nx, ny));
          const score = edge * edge * dot * dot * dot + 1e-6;

          const idx = rowOffset + x;
          // Early exit before bilinear sampling if this shot won't make top-2
          if (score <= b2Score[idx]) continue;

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

          const r = (sData[i00] * w00 + sData[i10] * w10 + sData[i01] * w01 + sData[i11] * w11) * gainR;
          const g = (sData[i00 + 1] * w00 + sData[i10 + 1] * w10 + sData[i01 + 1] * w01 + sData[i11 + 1] * w11) * gainG;
          const b = (sData[i00 + 2] * w00 + sData[i10 + 2] * w10 + sData[i01 + 2] * w01 + sData[i11 + 2] * w11) * gainB;

          if (score > b1Score[idx]) {
            // Demote current best to 2nd-best
            b2Score[idx] = b1Score[idx];
            b2R[idx] = b1R[idx];
            b2G[idx] = b1G[idx];
            b2B[idx] = b1B[idx];

            b1Score[idx] = score;
            b1R[idx] = r;
            b1G[idx] = g;
            b1B[idx] = b;
          } else {
            b2Score[idx] = score;
            b2R[idx] = r;
            b2G[idx] = g;
            b2B[idx] = b;
          }
        }
      }
    }

    // Write strip with sharp Voronoi selection + narrow smooth seam cross-fade
    const imgData = ctx.createImageData(outWidth, rows);
    const dst = imgData.data;
    for (let ry = 0; ry < rows; ry++) {
      const y = yStart + ry;
      const v = y / outHeight;
      const bgR = Math.round(14 + (1 - Math.abs(v - 0.5) * 2) * 10);
      const bgG = Math.round(16 + (1 - Math.abs(v - 0.5) * 2) * 12);
      const bgB = Math.round(22 + (1 - Math.abs(v - 0.5) * 2) * 16);

      const rowOffset = ry * outWidth;
      for (let x = 0; x < outWidth; x++) {
        const idx = rowOffset + x;
        const p = idx * 4;
        const s1 = b1Score[idx];

        if (s1 > 0) {
          let r = b1R[idx];
          let g = b1G[idx];
          let b = b1B[idx];

          const s2 = b2Score[idx];
          if (s2 > 0) {
            const ratio = s2 / s1; // 0..1 (1.0 right on the Voronoi seam)
            if (ratio > SEAM_THRESHOLD) {
              const tRaw = (ratio - SEAM_THRESHOLD) * INV_SEAM_SPAN;
              const blend2 = tRaw * tRaw * (3 - 2 * tRaw) * 0.5; // 0..0.5
              const blend1 = 1 - blend2;
              r = r * blend1 + b2R[idx] * blend2;
              g = g * blend1 + b2G[idx] * blend2;
              b = b * blend1 + b2B[idx] * blend2;
            }
          }

          dst[p] = Math.min(255, Math.max(0, (r + 0.5) | 0));
          dst[p + 1] = Math.min(255, Math.max(0, (g + 0.5) | 0));
          dst[p + 2] = Math.min(255, Math.max(0, (b + 0.5) | 0));
        } else {
          dst[p] = bgR;
          dst[p + 1] = bgG;
          dst[p + 2] = bgB;
        }
        dst[p + 3] = 255;
      }
    }

    ctx.putImageData(imgData, 0, yStart);
    onProgress(0.08 + ((s + 1) / numStrips) * 0.92);

    await new Promise((r) => setTimeout(r, 0));
  }

  return canvas;
}
