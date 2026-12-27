/**
 * 3D Quaternion & Spherical Geometry Math for WTQ 360
 * Right-handed World Frame: +X Right (East), +Y Up (Zenith), -Z Forward (Initial Facing)
 */

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function quatMultiply(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz
  ];
}

export function quatNormalize(q) {
  const len = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / len, q[1] / len, q[2] / len, q[3] / len];
}

export function quatConjugate(q) {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function quatFromAxisAngle(ax, ay, az, rad) {
  const half = rad * 0.5;
  const s = Math.sin(half);
  return [ax * s, ay * s, az * s, Math.cos(half)];
}

/**
 * Rotate 3D vector v by unit quaternion q.
 */
export function quatRotateVec(q, v) {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx)
  ];
}

/**
 * Convert unit quaternion to 3x3 column-major / row-major rotation matrix (9 floats).
 * Row-major: m[0..2] = row 0, m[3..5] = row 1, m[6..8] = row 2
 * v_out = M * v_in
 */
export function quatToMat3(q) {
  const [x, y, z, w] = q;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  return new Float32Array([
    1 - 2 * (yy + zz), 2 * (xy - wz),     2 * (xz + wy),
    2 * (xy + wz),     1 - 2 * (xx + zz), 2 * (yz - wx),
    2 * (xz - wy),     2 * (yz + wx),     1 - 2 * (xx + yy)
  ]);
}

/**
 * W3C DeviceOrientation (alpha, beta, gamma in degrees, screenAngle in degrees)
 * -> Camera-to-World unit quaternion in WTQ World Frame (+X Right, +Y Up, -Z Forward).
 */
export function deviceOrientationToQuat(alphaDeg, betaDeg, gammaDeg, screenAngleDeg = 0) {
  const alpha = (alphaDeg || 0) * DEG2RAD;
  const beta = (betaDeg || 0) * DEG2RAD;
  const gamma = (gammaDeg || 0) * DEG2RAD;
  const orient = (screenAngleDeg || 0) * DEG2RAD;

  // Intrinsic Z-X'-Y'' rotation: q_dev_to_enu = Qz(alpha) * Qx(beta) * Qy(gamma)
  const qz = quatFromAxisAngle(0, 0, 1, alpha);
  const qx = quatFromAxisAngle(1, 0, 0, beta);
  const qy = quatFromAxisAngle(0, 1, 0, gamma);
  let q = quatMultiply(quatMultiply(qz, qx), qy);

  // Convert ENU (+Z up, +Y north) to World (+Y up, -Z forward): rotate -90 deg around X
  const qEnuToWorld = quatFromAxisAngle(1, 0, 0, -Math.PI / 2);
  q = quatMultiply(qEnuToWorld, q);

  // Adjust for screen orientation (portrait/landscape)
  if (orient !== 0) {
    const qScreen = quatFromAxisAngle(0, 0, 1, -orient);
    q = quatMultiply(q, qScreen);
  }

  return quatNormalize(q);
}

/**
 * Create a camera-to-world quaternion from yaw (deg, + right) and pitch (deg, + up).
 * Useful for demo mode and testing.
 */
export function yawPitchToQuat(yawDeg, pitchDeg, rollDeg = 0) {
  // Looking right (+yaw) is negative rotation around +Y
  const qYaw = quatFromAxisAngle(0, 1, 0, -yawDeg * DEG2RAD);
  // Looking up (+pitch) is positive rotation around +X
  const qPitch = quatFromAxisAngle(1, 0, 0, pitchDeg * DEG2RAD);
  const qRoll = quatFromAxisAngle(0, 0, 1, rollDeg * DEG2RAD);
  return quatNormalize(quatMultiply(quatMultiply(qYaw, qPitch), qRoll));
}

/**
 * Extract yaw angle (radians, + right from -Z) of a camera-to-world quaternion.
 */
export function extractYawRad(q) {
  const fwd = quatRotateVec(q, [0, 0, -1]);
  return Math.atan2(fwd[0], -fwd[2]);
}

/**
 * Apply yaw zeroing so initial forward faces -Z.
 */
export function applyYawOffset(q, yawOffsetRad) {
  const qOffset = quatFromAxisAngle(0, 1, 0, yawOffsetRad);
  return quatNormalize(quatMultiply(qOffset, q));
}

/**
 * Spherical coordinates (yawDeg: + right, pitchDeg: + up) -> unit 3D vector in World Frame.
 */
export function sphericalToVec(yawDeg, pitchDeg) {
  const yaw = yawDeg * DEG2RAD;
  const pitch = pitchDeg * DEG2RAD;
  const cosP = Math.cos(pitch);
  return [
    cosP * Math.sin(yaw),
    Math.sin(pitch),
    -cosP * Math.cos(yaw)
  ];
}

/**
 * Angular distance in degrees between two unit 3D vectors.
 */
export function angleBetweenDeg(a, b) {
  const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  return Math.acos(dot) * RAD2DEG;
}

/**
 * Angular difference in degrees between two quaternions.
 */
export function quatAngleDeg(q1, q2) {
  const dot = Math.abs(q1[0] * q2[0] + q1[1] * q2[1] + q1[2] * q2[2] + q1[3] * q2[3]);
  return 2 * Math.acos(Math.min(1, dot)) * RAD2DEG;
}

/**
 * Generate the 26-point 360° sphere capture grid (Google Street View style):
 * - 8 horizon shots (pitch 0°)
 * - 8 upper ring shots (pitch +42°)
 * - 8 lower ring shots (pitch -42°)
 * - 1 zenith shot (pitch +84°)
 * - 1 nadir shot (pitch -84°)
 */
export function generateSphereTargets() {
  const targets = [];
  let id = 0;

  // Ring 1: Horizon (start right in front of user, sweep right)
  for (let i = 0; i < 8; i++) {
    const yaw = i * 45;
    targets.push({
      id: id++,
      ring: 'horizon',
      ringLabel: 'Rovina očí',
      yaw,
      pitch: 0,
      dir: sphericalToVec(yaw, 0),
      captured: false
    });
  }

  // Ring 2: Upper (+42°)
  for (let i = 0; i < 8; i++) {
    const yaw = (i * 45 + 22.5) % 360;
    targets.push({
      id: id++,
      ring: 'upper',
      ringLabel: 'Horní řada',
      yaw,
      pitch: 42,
      dir: sphericalToVec(yaw, 42),
      captured: false
    });
  }

  // Zenith (+84°)
  targets.push({
    id: id++,
    ring: 'zenith',
    ringLabel: 'Přímo nahoru',
    yaw: 0,
    pitch: 84,
    dir: sphericalToVec(0, 84),
    captured: false
  });

  // Ring 3: Lower (-42°)
  for (let i = 0; i < 8; i++) {
    const yaw = (i * 45 + 22.5) % 360;
    targets.push({
      id: id++,
      ring: 'lower',
      ringLabel: 'Dolní řada',
      yaw,
      pitch: -42,
      dir: sphericalToVec(yaw, -42),
      captured: false
    });
  }

  // Nadir (-84°)
  targets.push({
    id: id++,
    ring: 'nadir',
    ringLabel: 'Přímo dolů',
    yaw: 0,
    pitch: -84,
    dir: sphericalToVec(0, -84),
    captured: false
  });

  return targets;
}
