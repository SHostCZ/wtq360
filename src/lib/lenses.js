/**
 * Physical Rear Camera Lens Discovery for WTQ 360
 * Enumerates ONLY physical rear lenses (e.g. 0.5× Ultra Wide, 1× Wide, 2×/3×/5× Telephoto)
 * by filtering out front cameras and virtual multi-camera aggregates (Dual/Triple),
 * and never applying digital zoom.
 */

const FRONT_RE = /front|face|truedepth|selfie|přední|predni/i;
const VIRTUAL_MULTI_RE = /dual|triple|multi|virtual|continuity|desk\s*view/i;
const ULTRA_WIDE_RE = /ultra\s*[-]?\s*wide|0\.5|ultraširok|ultrasir/i;
const TELE_RE = /telephoto|tele\b|periscope/i;
const WIDE_RE = /\bwide\b|back\s+camera|rear|zadní|zadni|main/i;

function classifyLens(device, index) {
  const label = (device.label || '').trim();

  if (ULTRA_WIDE_RE.test(label)) {
    return {
      deviceId: device.deviceId,
      key: 'ultrawide',
      shortLabel: '0.5×',
      rawLabel: label,
      order: 0,
      vFovDeg: 104,
      gridPreset: 'ultrawide'
    };
  }

  if (TELE_RE.test(label)) {
    let shortLabel = '2×';
    let vFovDeg = 38;
    if (/5\s*x|120\s*mm|tetraprism/i.test(label)) {
      shortLabel = '5×';
      vFovDeg = 20;
    } else if (/3\s*x|77\s*mm/i.test(label)) {
      shortLabel = '3×';
      vFovDeg = 28;
    } else if (/2\.5\s*x/i.test(label)) {
      shortLabel = '2.5×';
      vFovDeg = 32;
    }
    return {
      deviceId: device.deviceId,
      key: `tele-${index}`,
      shortLabel,
      rawLabel: label,
      order: 2 + index * 0.01,
      vFovDeg,
      gridPreset: 'standard'
    };
  }

  return {
    deviceId: device.deviceId,
    key: 'wide',
    shortLabel: '1×',
    rawLabel: label || 'Zadní kamera',
    order: 1 + index * 0.01,
    vFovDeg: 70,
    gridPreset: 'standard'
  };
}

/**
 * Discover physical rear lenses after camera permission has been granted.
 * @param {string|null} activeDeviceId - Currently active video track deviceId
 * @returns {Promise<Array>} Sorted list of physical rear lenses
 */
export async function detectPhysicalRearLenses(activeDeviceId = null) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
    return [];
  }

  const allDevices = await navigator.mediaDevices.enumerateDevices();
  const videoInputs = allDevices.filter((d) => d.kind === 'videoinput' && d.deviceId);

  // Exclude front-facing cameras
  const rearCandidates = videoInputs.filter((d) => !FRONT_RE.test(d.label || ''));

  // Exclude virtual multi-camera aggregates (Dual/Triple Camera) whenever individual physical lenses exist
  const physicalOnly = rearCandidates.filter((d) => !VIRTUAL_MULTI_RE.test(d.label || ''));
  const pool = physicalOnly.length > 0 ? physicalOnly : rearCandidates;

  // Deduplicate by role if a device exposes identical unnamed entries, keeping activeDeviceId preferred
  const classified = pool.map((d, idx) => classifyLens(d, idx));

  // If multiple telephoto lenses have the same default "2×" label, distinguish them as 2×, 3×, ...
  const seenLabels = new Map();
  classified.sort((a, b) => a.order - b.order);

  const unique = [];
  for (const lens of classified) {
    // Skip duplicate 1× entries if one is already chosen (prefer the active device or explicit Wide)
    if (lens.shortLabel === '1×' && seenLabels.has('1×')) {
      const existingIdx = seenLabels.get('1×');
      if (lens.deviceId === activeDeviceId || (WIDE_RE.test(lens.rawLabel) && !WIDE_RE.test(unique[existingIdx].rawLabel))) {
        unique[existingIdx] = lens;
      }
      continue;
    }

    if (lens.shortLabel === '0.5×' && seenLabels.has('0.5×')) {
      continue;
    }

    let finalLabel = lens.shortLabel;
    if (seenLabels.has(finalLabel)) {
      // Secondary physical telephoto lens
      finalLabel = finalLabel === '2×' ? '3×' : `${unique.length + 1}×`;
      lens.shortLabel = finalLabel;
      if (finalLabel === '3×') lens.vFovDeg = 28;
    }

    seenLabels.set(finalLabel, unique.length);
    unique.push(lens);
  }

  return unique;
}
