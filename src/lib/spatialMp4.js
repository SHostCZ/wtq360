/**
 * Spatial Media V2 (RFC / Google Photos / YouTube) 360° Equirectangular MP4 Metadata Injector
 * Injects `st3d` (mono) and `sv3d` (`svhd` + `proj` -> `prhd` + `equi`) boxes into the video
 * track's sample entry (`avc1` / `hvc1` / `hev1` / `vp09` / `av01`) inside `moov/trak/mdia/minf/stbl/stsd`.
 */

function strToBytes(s) {
  const arr = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
  return arr;
}

function readU32(buf, off) {
  return (
    ((buf[off] << 24) >>> 0) +
    ((buf[off + 1] << 16) >>> 0) +
    ((buf[off + 2] << 8) >>> 0) +
    (buf[off + 3] >>> 0)
  );
}

function writeU32(buf, off, val) {
  buf[off] = (val >>> 24) & 0xff;
  buf[off + 1] = (val >>> 16) & 0xff;
  buf[off + 2] = (val >>> 8) & 0xff;
  buf[off + 3] = val & 0xff;
}

function readType(buf, off) {
  return String.fromCharCode(buf[off], buf[off + 1], buf[off + 2], buf[off + 3]);
}

function makeBox(type, ...parts) {
  let payloadLen = 0;
  for (const p of parts) payloadLen += p.length;
  const total = 8 + payloadLen;
  const out = new Uint8Array(total);
  writeU32(out, 0, total);
  out.set(strToBytes(type), 4);
  let pos = 8;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

/**
 * Build Spatial Media V2 boxes: `st3d` (mono) + `sv3d` (equirectangular 360°).
 */
export function buildSpatialMediaV2Boxes() {
  // st3d: version(1)=0, flags(3)=0, stereo_mode(1)=0 (mono)
  const st3d = makeBox('st3d', new Uint8Array([0, 0, 0, 0, 0]));

  // svhd: version(1)=0, flags(3)=0, metadata_source="WTQ 360\0"
  const srcBytes = strToBytes('WTQ 360\0');
  const svhdPayload = new Uint8Array(4 + srcBytes.length);
  svhdPayload.set(srcBytes, 4);
  const svhd = makeBox('svhd', svhdPayload);

  // prhd: version(1)=0, flags(3)=0, yaw(4)=0, pitch(4)=0, roll(4)=0
  const prhd = makeBox('prhd', new Uint8Array(16));

  // equi: version(1)=0, flags(3)=0, bounds top(4)=0, bottom(4)=0, left(4)=0, right(4)=0
  const equi = makeBox('equi', new Uint8Array(20));

  const proj = makeBox('proj', prhd, equi);
  const sv3d = makeBox('sv3d', svhd, proj);

  const combined = new Uint8Array(st3d.length + sv3d.length);
  combined.set(st3d, 0);
  combined.set(sv3d, st3d.length);
  return combined;
}

/**
 * Find direct child box of `type` within [start, end).
 */
function findBox(buf, start, end, type) {
  let pos = start;
  while (pos + 8 <= end) {
    const size = readU32(buf, pos);
    if (size < 8 || pos + size > end) break;
    if (readType(buf, pos + 4) === type) {
      return { offset: pos, size, end: pos + size };
    }
    pos += size;
  }
  return null;
}

/**
 * Inject Spatial Media V2 (`st3d` + `sv3d`) into an MP4 Uint8Array.
 * Works safely whether `moov` is after `mdat` (fastStart: false) or before `mdat`.
 */
export function injectSpatial360Mp4(mp4Bytes) {
  if (!(mp4Bytes instanceof Uint8Array)) {
    throw new TypeError('mp4Bytes must be a Uint8Array');
  }

  const moov = findBox(mp4Bytes, 0, mp4Bytes.length, 'moov');
  if (!moov) throw new Error('Invalid MP4: missing moov box');

  // Locate video trak (the trak containing vmhd inside minf, or first trak with visual sample entry)
  let pos = moov.offset + 8;
  let targetPath = null;

  while (pos + 8 <= moov.end) {
    const size = readU32(mp4Bytes, pos);
    if (size < 8 || pos + size > moov.end) break;
    if (readType(mp4Bytes, pos + 4) === 'trak') {
      const trak = { offset: pos, size, end: pos + size };
      const mdia = findBox(mp4Bytes, trak.offset + 8, trak.end, 'mdia');
      const minf = mdia && findBox(mp4Bytes, mdia.offset + 8, mdia.end, 'minf');
      const stbl = minf && findBox(mp4Bytes, minf.offset + 8, minf.end, 'stbl');
      const stsd = stbl && findBox(mp4Bytes, stbl.offset + 8, stbl.end, 'stsd');
      if (stsd && stsd.size > 16) {
        // stsd payload: version+flags(4), entry_count(4), then first sample entry box
        const entryOff = stsd.offset + 16;
        const entrySize = readU32(mp4Bytes, entryOff);
        const entryType = readType(mp4Bytes, entryOff + 4);
        if (
          entrySize >= 86 &&
          entryOff + entrySize <= stsd.end &&
          ['avc1', 'avc3', 'hvc1', 'hev1', 'vp09', 'av01', 'mp4v'].includes(entryType)
        ) {
          targetPath = {
            moov,
            trak,
            mdia,
            minf,
            stbl,
            stsd,
            entry: { offset: entryOff, size: entrySize, end: entryOff + entrySize }
          };
          break;
        }
      }
    }
    pos += size;
  }

  if (!targetPath) {
    throw new Error('Invalid MP4: could not locate video sample entry in stsd');
  }

  const spatialBoxes = buildSpatialMediaV2Boxes();
  const delta = spatialBoxes.length;
  const insertAt = targetPath.entry.end;

  // Build new MP4 buffer with spatial boxes appended inside the video sample entry
  const out = new Uint8Array(mp4Bytes.length + delta);
  out.set(mp4Bytes.subarray(0, insertAt), 0);
  out.set(spatialBoxes, insertAt);
  out.set(mp4Bytes.subarray(insertAt), insertAt + delta);

  // Update sizes of all ancestor boxes
  const ancestors = [
    targetPath.moov,
    targetPath.trak,
    targetPath.mdia,
    targetPath.minf,
    targetPath.stbl,
    targetPath.stsd,
    targetPath.entry
  ];
  for (const box of ancestors) {
    writeU32(out, box.offset, box.size + delta);
  }

  // If mdat appears AFTER moov, shift all stco chunk offsets by +delta
  const mdat = findBox(mp4Bytes, 0, mp4Bytes.length, 'mdat');
  if (mdat && mdat.offset > moov.offset) {
    const stco = findBox(out, targetPath.stbl.offset + 8, targetPath.stbl.offset + targetPath.stbl.size + delta, 'stco');
    if (stco) {
      const count = readU32(out, stco.offset + 12);
      for (let i = 0; i < count; i++) {
        const entryPos = stco.offset + 16 + i * 4;
        writeU32(out, entryPos, readU32(out, entryPos) + delta);
      }
    }
  }

  return out;
}
