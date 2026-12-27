/**
 * Live AR Guidance HUD Renderer for WTQ 360
 * Projects 3D sphere targets onto the live camera feed, connects all targets with
 * sleek spherical guide lines, draws directional AR arrows, alignment reticle,
 * and computes live Czech instructions.
 */

import { quatConjugate, quatRotateVec, angleBetweenDeg } from './math3d.js';

const RING_ORDER = ['horizon', 'upper', 'zenith', 'lower', 'nadir'];

let cachedTargetsRef = null;
let cachedEdges = [];

/**
 * Build spherical mesh edges connecting all targets:
 * - Closed loops around every ring (horizon, upper, zenith, lower, nadir)
 * - Vertical ribs connecting each ring to its adjacent ring
 */
function getTargetEdges(targets) {
  if (cachedTargetsRef === targets) return cachedEdges;
  cachedTargetsRef = targets;

  const edges = [];
  const edgeSet = new Set();
  const addEdge = (a, b) => {
    const key = a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`;
    if (!edgeSet.has(key)) {
      edgeSet.add(key);
      edges.push([a, b]);
    }
  };

  const byRing = {};
  for (const r of RING_ORDER) {
    byRing[r] = targets.filter((t) => t.ring === r);
  }

  // 1. Horizontal loops within each ring
  for (const r of RING_ORDER) {
    const list = byRing[r];
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) {
      addEdge(list[i], list[(i + 1) % list.length]);
    }
  }

  // 2. Vertical connectors between adjacent rings (connect each node to nearest node in neighbor ring)
  const ringPairs = [
    ['upper', 'horizon'],
    ['zenith', 'upper'],
    ['lower', 'horizon'],
    ['nadir', 'lower']
  ];
  for (const [rA, rB] of ringPairs) {
    const listA = byRing[rA];
    const listB = byRing[rB];
    if (!listA.length || !listB.length) continue;
    for (const a of listA) {
      let best = listB[0];
      let bestAng = angleBetweenDeg(a.dir, best.dir);
      for (let i = 1; i < listB.length; i++) {
        const ang = angleBetweenDeg(a.dir, listB[i].dir);
        if (ang < bestAng) {
          bestAng = ang;
          best = listB[i];
        }
      }
      addEdge(a, best);
    }
  }

  cachedEdges = edges;
  return edges;
}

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
export function computeGuidanceText(nextTarget, camLocalDir, lockProgress, isSteady, capturedCount, inTarget = false) {
  if (!nextTarget) {
    return {
      title: 'Hotovo! Všechny snímky zachyceny',
      sub: 'Skládám tvoji 360° fotku...'
    };
  }

  const angle = Math.acos(Math.max(-1, Math.min(1, -camLocalDir[2]))) * (180 / Math.PI);

  if (inTarget) {
    return {
      title: isSteady ? 'Drž v klidu…' : 'Nehýbej se!',
      sub: isSteady
        ? `${nextTarget.ringLabel} • Automatické focení`
        : 'Zastav telefon přesně v bodu'
    };
  }

  if (capturedCount === 0 && angle < 18) {
    return {
      title: 'Namiř kroužek na oranžovou tečku',
      sub: 'Otáčej se kolem telefonu, ne kolem sebe'
    };
  }

  const [lx, ly, lz] = camLocalDir;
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
    vFovDeg = 70,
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

  // 1. Spherical connecting lines between all target points
  const edges = getTargetEdges(targets);
  const lineWidthBase = Math.max(1.6, Math.min(width, height) * 0.0026);
  const SUBDIV = 5;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let e = 0; e < edges.length; e++) {
    const [a, b] = edges[e];
    const isNextEdge =
      nextTarget && (a.id === nextTarget.id || b.id === nextTarget.id);
    const bothCaptured = a.captured && b.captured;

    ctx.beginPath();
    let penDown = false;
    for (let s = 0; s <= SUBDIV; s++) {
      const t = s / SUBDIV;
      // Normalized linear interpolation along sphere great-circle arc
      const ix = a.dir[0] * (1 - t) + b.dir[0] * t;
      const iy = a.dir[1] * (1 - t) + b.dir[1] * t;
      const iz = a.dir[2] * (1 - t) + b.dir[2] * t;
      const invLen = 1 / (Math.hypot(ix, iy, iz) || 1);
      const p = projectWorldDir([ix * invLen, iy * invLen, iz * invLen]);

      if (
        p.visible &&
        p.x > -300 &&
        p.x < width + 300 &&
        p.y > -300 &&
        p.y < height + 300
      ) {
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

    if (bothCaptured) {
      ctx.strokeStyle = 'rgba(72, 232, 138, 0.36)';
      ctx.lineWidth = lineWidthBase;
    } else if (isNextEdge) {
      ctx.strokeStyle = 'rgba(245, 166, 35, 0.52)';
      ctx.lineWidth = lineWidthBase * 1.35;
    } else {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
      ctx.lineWidth = lineWidthBase;
    }
    ctx.stroke();
  }
  ctx.restore();

  // 2. Render all projected 3D sphere targets (larger, crisp, easy to aim at)
  const pulse = 0.5 + 0.5 * Math.sin(timeMs * 0.0055);
  const dotRadius = Math.max(19, Math.min(width, height) * 0.044);

  for (const t of targets) {
    const p = projectWorldDir(t.dir);
    if (!p.visible) continue;
    if (p.x < -100 || p.x > width + 100 || p.y < -100 || p.y > height + 100) continue;

    const isNext = nextTarget && t.id === nextTarget.id;
    const isLocked = activeLockTarget && t.id === activeLockTarget.id;

    if (t.captured) {
      // Captured dot: emerald ring + checkmark
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, dotRadius * 0.72, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(46, 204, 113, 0.28)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(72, 232, 138, 0.85)';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.beginPath();
      const s = dotRadius * 0.32;
      ctx.moveTo(p.x - s, p.y + s * 0.05);
      ctx.lineTo(p.x - s * 0.2, p.y + s * 0.8);
      ctx.lineTo(p.x + s * 1.05, p.y - s * 0.65);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.8;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
    } else if (isNext || isLocked) {
      // Recommended target: large pulsing warm amber AR beacon
      ctx.save();
      const haloR = dotRadius * (1.32 + pulse * 0.38);
      ctx.beginPath();
      ctx.arc(p.x, p.y, haloR, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(245, 166, 35, ${0.5 - pulse * 0.28})`;
      ctx.lineWidth = 3.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(p.x, p.y, dotRadius, 0, Math.PI * 2);
      ctx.fillStyle = isLocked ? '#ffbe4d' : '#f5a623';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(p.x, p.y, dotRadius * 0.3, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
    } else {
      // Other uncaptured targets: larger clear translucent white dots
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, dotRadius * 0.68, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.30)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.80)';
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.restore();
    }
  }

  // 3. Central Optical Reticle + Lock Progress Ring (sized around the larger dot)
  const reticleR = Math.max(32, Math.min(width, height) * 0.078);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, reticleR, 0, Math.PI * 2);
  ctx.strokeStyle = lockProgress > 0.05 ? 'rgba(245, 166, 35, 0.6)' : 'rgba(255, 255, 255, 0.62)';
  ctx.lineWidth = 2.8;
  ctx.stroke();

  const tickLen = 8;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.lineWidth = 2.2;
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (reticleR + 4), cy + Math.sin(a) * (reticleR + 4));
    ctx.lineTo(cx + Math.cos(a) * (reticleR + 4 + tickLen), cy + Math.sin(a) * (reticleR + 4 + tickLen));
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  if (lockProgress > 0.01) {
    ctx.beginPath();
    ctx.arc(cx, cy, reticleR + 7, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, lockProgress));
    ctx.strokeStyle = '#f5a623';
    ctx.lineWidth = 5.5;
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  ctx.restore();

  // 4. Directional AR Arrow pointing toward the next target when not centered
  if (nextTarget) {
    const local = quatRotateVec(qInv, nextTarget.dir);
    const angleDeg = Math.acos(Math.max(-1, Math.min(1, -local[2]))) * (180 / Math.PI);

    if (angleDeg > 8) {
      const dirAngle = Math.atan2(-local[1], local[0]);
      const arrowDist = reticleR + 36 + pulse * 6;
      const ax = cx + Math.cos(dirAngle) * arrowDist;
      const ay = cy + Math.sin(dirAngle) * arrowDist;

      ctx.save();
      ctx.translate(ax, ay);
      ctx.rotate(dirAngle);

      ctx.beginPath();
      ctx.moveTo(15, 0);
      ctx.lineTo(-6, -12);
      ctx.lineTo(-1, 0);
      ctx.lineTo(-6, 12);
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
