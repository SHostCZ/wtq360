/**
 * Live AR Guidance HUD Renderer for WTQ 360
 * Projects 3D sphere targets onto the live camera feed, draws directional AR arrows,
 * horizon reference line, alignment reticle, and computes live Czech instructions.
 */

import { quatConjugate, quatRotateVec, angleBetweenDeg } from './math3d.js';

const RING_ORDER = ['horizon', 'upper', 'zenith', 'lower', 'nadir'];

/**
 * Pick the best next target for the user to aim at:
 * prioritizes completing the current ring in nearest-first order so movement feels natural.
 */
export function selectNextTarget(targets, cameraFwd) {
  for (const ring of RING_ORDER) {
    const remaining = targets.filter((t) => !t.captured && t.ring === ring);
    if (remaining.length > 0) {
      let best = remaining[0];
      let bestAngle = angleBetweenDeg(cameraFwd, best.dir);
      for (let i = 1; i < remaining.length; i++) {
        const ang = angleBetweenDeg(cameraFwd, remaining[i].dir);
        if (ang < bestAngle) {
          bestAngle = ang;
          best = remaining[i];
        }
      }
      return best;
    }
  }
  return null;
}

/**
 * Compute natural Czech AR guidance text based on where the target is in camera space.
 */
export function computeGuidanceText(nextTarget, camLocalDir, lockProgress, isSteady, capturedCount) {
  if (!nextTarget) {
    return {
      title: 'Hotovo! Všech 26 snímků zachyceno',
      sub: 'Skládám tvoji 360° fotku...'
    };
  }

  const angle = Math.acos(Math.max(-1, Math.min(1, -camLocalDir[2]))) * (180 / Math.PI);

  if (lockProgress > 0.05) {
    return {
      title: isSteady ? 'Drž telefon v klidu...' : 'Mírně zpomal pohyb',
      sub: `${nextTarget.ringLabel} • Automatické focení`
    };
  }

  if (capturedCount === 0 && angle < 18) {
    return {
      title: 'Namiř kroužek na oranžovou tečku',
      sub: 'Otáčej se kolem telefonu, ne kolem sebe'
    };
  }

  const [lx, ly, lz] = camLocalDir;
  // lz < 0 means in front of camera
  if (angle < 12) {
    return {
      title: 'Dolaď kroužek přesně na tečku',
      sub: nextTarget.ringLabel
    };
  }

  const absX = Math.abs(lx);
  const absY = Math.abs(ly);

  if (absY > absX * 1.15) {
    return {
      title: ly > 0 ? 'Nakloň telefon nahoru' : 'Nakloň telefon dolů',
      sub: nextTarget.ringLabel
    };
  }

  if (lz > 0.25) {
    return {
      title: lx >= 0 ? 'Otoč se doprava' : 'Otoč se doleva',
      sub: `${nextTarget.ringLabel} • Další bod je za tebou`
    };
  }

  return {
    title: lx >= 0 ? 'Otoč se mírně doprava' : 'Otoč se mírně doleva',
    sub: nextTarget.ringLabel
  };
}

/**
 * Render the full-screen AR guidance canvas for the current frame.
 */
export function renderArHud(ctx, width, height, state) {
  const {
    quat,
    targets,
    nextTarget,
    activeLockTarget,
    lockProgress,
    vFovDeg = 68,
    timeMs = 0
  } = state;

  ctx.clearRect(0, 0, width, height);

  const cx = width * 0.5;
  const cy = height * 0.5;
  const vFovRad = (vFovDeg * Math.PI) / 180;
  const fy = (height * 0.5) / Math.tan(vFovRad * 0.5);
  const fx = fy;

  const qInv = quatConjugate(quat);

  const projectWorldDir = (dir) => {
    const local = quatRotateVec(qInv, dir);
    if (local[2] >= -0.08) return { visible: false, local };
    const sx = cx + (local[0] / -local[2]) * fx;
    const sy = cy - (local[1] / -local[2]) * fy;
    return { visible: true, x: sx, y: sy, local };
  };

  // 1. Subtle AR horizon guide ring (pitch = 0°)
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = Math.max(1.5, width * 0.0025);
  ctx.setLineDash([8, 8]);
  ctx.beginPath();
  let penDown = false;
  for (let deg = 0; deg <= 360; deg += 5) {
    const rad = (deg * Math.PI) / 180;
    const p = projectWorldDir([Math.sin(rad), 0, -Math.cos(rad)]);
    if (p.visible && p.x > -200 && p.x < width + 200 && p.y > -200 && p.y < height + 200) {
      if (!penDown) {
        ctx.moveTo(p.x, p.y);
        penDown = true;
      } else {
        ctx.lineTo(p.x, p.y);
      }
    } else {
      penDown = false;
    }
  }
  ctx.stroke();
  ctx.restore();

  // 2. Render all projected 3D sphere targets
  const pulse = 0.5 + 0.5 * Math.sin(timeMs * 0.0055);
  const dotRadius = Math.max(12, Math.min(width, height) * 0.028);

  for (const t of targets) {
    const p = projectWorldDir(t.dir);
    if (!p.visible) continue;
    if (p.x < -80 || p.x > width + 80 || p.y < -80 || p.y > height + 80) continue;

    const isNext = nextTarget && t.id === nextTarget.id;
    const isLocked = activeLockTarget && t.id === activeLockTarget.id;

    if (t.captured) {
      // Captured dot: subtle emerald ring + checkmark
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, dotRadius * 0.72, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(46, 204, 113, 0.24)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(72, 232, 138, 0.75)';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Small checkmark
      ctx.beginPath();
      const s = dotRadius * 0.34;
      ctx.moveTo(p.x - s, p.y + s * 0.05);
      ctx.lineTo(p.x - s * 0.2, p.y + s * 0.8);
      ctx.lineTo(p.x + s * 1.05, p.y - s * 0.65);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    } else if (isNext || isLocked) {
      // Recommended target: pulsing warm amber AR beacon
      ctx.save();
      const haloR = dotRadius * (1.35 + pulse * 0.45);
      ctx.beginPath();
      ctx.arc(p.x, p.y, haloR, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(245, 166, 35, ${0.45 - pulse * 0.28})`;
      ctx.lineWidth = 3;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(p.x, p.y, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = isLocked ? '#ffbe4d' : '#f5a623';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.stroke();

      // Inner bright core
      ctx.beginPath();
      ctx.arc(p.x, p.y, dotRadius * 0.32, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
    } else {
      // Other uncaptured targets: clean translucent white dots
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, dotRadius * 0.62, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 3. Central Optical Reticle + Lock Progress Ring
  const reticleR = Math.max(28, Math.min(width, height) * 0.068);
  ctx.save();
  // Outer translucent ring
  ctx.beginPath();
  ctx.arc(cx, cy, reticleR, 0, Math.PI * 2);
  ctx.strokeStyle = lockProgress > 0.05 ? 'rgba(245, 166, 35, 0.5)' : 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // Four subtle precision ticks
  const tickLen = 7;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (reticleR + 3), cy + Math.sin(a) * (reticleR + 3));
    ctx.lineTo(cx + Math.cos(a) * (reticleR + 3 + tickLen), cy + Math.sin(a) * (reticleR + 3 + tickLen));
    ctx.stroke();
  }

  // Center tiny dot
  ctx.beginPath();
  ctx.arc(cx, cy, 3, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  // Circular auto-capture progress arc
  if (lockProgress > 0.01) {
    ctx.beginPath();
    ctx.arc(cx, cy, reticleR + 6, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, lockProgress));
    ctx.strokeStyle = '#f5a623';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  ctx.restore();

  // 4. Directional AR Arrow pointing toward the next target when not centered
  if (nextTarget) {
    const local = quatRotateVec(qInv, nextTarget.dir);
    const angleDeg = Math.acos(Math.max(-1, Math.min(1, -local[2]))) * (180 / Math.PI);

    if (angleDeg > 8) {
      // Screen-space direction from center toward target
      const dirAngle = Math.atan2(-local[1], local[0]);
      const arrowDist = reticleR + 34 + pulse * 6;
      const ax = cx + Math.cos(dirAngle) * arrowDist;
      const ay = cy + Math.sin(dirAngle) * arrowDist;

      ctx.save();
      ctx.translate(ax, ay);
      ctx.rotate(dirAngle);

      // Crisp AR chevron arrow
      ctx.beginPath();
      ctx.moveTo(14, 0);
      ctx.lineTo(-6, -11);
      ctx.lineTo(-1, 0);
      ctx.lineTo(-6, 11);
      ctx.closePath();
      ctx.fillStyle = '#f5a623';
      ctx.fill();
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();
    }

    return local;
  }

  return [0, 0, -1];
}
