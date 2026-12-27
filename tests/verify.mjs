import assert from 'node:assert/strict';
import {
  deviceOrientationToQuat,
  quatRotateVec,
  generateSphereTargets,
  extractYawRad,
  applyYawOffset
} from '../src/lib/math3d.js';
import { injectGpanoMetadata } from '../src/lib/gpano.js';

function approx(a, b, eps = 1e-3) {
  assert.ok(Math.abs(a - b) <= eps, `Expected ${a} ≈ ${b} (diff ${Math.abs(a - b)})`);
}

// 1. Verify DeviceOrientation -> World Camera orientation
// Upright portrait phone facing North: alpha=0, beta=90, gamma=0 -> camera looks at (0, 0, -1)
const qNorth = deviceOrientationToQuat(0, 90, 0, 0);
const fwdNorth = quatRotateVec(qNorth, [0, 0, -1]);
approx(fwdNorth[0], 0);
approx(fwdNorth[1], 0);
approx(fwdNorth[2], -1);

// Turning right 90 deg (alpha = -90) -> camera looks East (+1, 0, 0)
const qEast = deviceOrientationToQuat(-90, 90, 0, 0);
const fwdEast = quatRotateVec(qEast, [0, 0, -1]);
approx(fwdEast[0], 1);
approx(fwdEast[1], 0);
approx(fwdEast[2], 0);

// Tilting up 45 deg (beta = 135) -> camera looks up-forward (0, +0.707, -0.707)
const qUp = deviceOrientationToQuat(0, 135, 0, 0);
const fwdUp = quatRotateVec(qUp, [0, 0, -1]);
approx(fwdUp[0], 0);
approx(fwdUp[1], Math.SQRT1_2);
approx(fwdUp[2], -Math.SQRT1_2);

// Tilting down 45 deg (beta = 45) -> camera looks down-forward (0, -0.707, -0.707)
const qDown = deviceOrientationToQuat(0, 45, 0, 0);
const fwdDown = quatRotateVec(qDown, [0, 0, -1]);
approx(fwdDown[0], 0);
approx(fwdDown[1], -Math.SQRT1_2);
approx(fwdDown[2], -Math.SQRT1_2);

// Yaw zeroing calibration
const qArbitrary = deviceOrientationToQuat(123, 90, 0, 0);
const offset = extractYawRad(qArbitrary);
const qZeroed = applyYawOffset(qArbitrary, offset);
const fwdZeroed = quatRotateVec(qZeroed, [0, 0, -1]);
approx(fwdZeroed[0], 0);
approx(fwdZeroed[1], 0);
approx(fwdZeroed[2], -1);

// 2. Verify 40 sphere targets
const targets = generateSphereTargets();
assert.equal(targets.length, 40);
for (const t of targets) {
  const len = Math.hypot(t.dir[0], t.dir[1], t.dir[2]);
  approx(len, 1, 1e-6);
}

// 3. Verify GPano XMP JPEG injection
// Minimal mock JPEG: SOI (FF D8) + APP0 (FF E0 00 04 00 00) + EOI (FF D9)
const mockJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xd9]);
const tagged = injectGpanoMetadata(mockJpeg, 4096, 2048, 0);

// Must start with SOI + original APP0
assert.equal(tagged[0], 0xff);
assert.equal(tagged[1], 0xd8);
assert.equal(tagged[2], 0xff);
assert.equal(tagged[3], 0xe0);

// APP1 XMP must start right after APP0 (offset 8)
assert.equal(tagged[8], 0xff);
assert.equal(tagged[9], 0xe1);
const segLen = (tagged[10] << 8) | tagged[11];
assert.equal(tagged[8 + 2 + segLen], 0xff);
assert.equal(tagged[8 + 2 + segLen + 1], 0xd9);

const xmlStr = new TextDecoder().decode(tagged.subarray(12, 10 + segLen));
assert.ok(xmlStr.startsWith('http://ns.adobe.com/xap/1.0/\0'));
assert.ok(xmlStr.includes('GPano:ProjectionType="equirectangular"'));
assert.ok(xmlStr.includes('GPano:UsePanoramaViewer="True"'));
assert.ok(xmlStr.includes('GPano:FullPanoWidthPixels="4096"'));
assert.ok(xmlStr.includes('GPano:FullPanoHeightPixels="2048"'));

console.log('All WTQ 360 math3d & GPano verification tests passed!');
