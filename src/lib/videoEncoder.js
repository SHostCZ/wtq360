/**
 * Client-side 360° MP4 Stop-Motion / Timelapse Encoder
 * Uses WebCodecs VideoEncoder (H.264) + mp4-muxer, then injects Spatial Media V2 (sv3d + st3d)
 * 360° equirectangular metadata so Google Photos & YouTube play it as an interactive 360° video.
 */

import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { injectSpatial360Mp4 } from './spatialMp4.js';

export const VIDEO_WIDTH = 2048;
export const VIDEO_HEIGHT = 1024;

async function findSupportedH264Config(width, height, fps) {
  const candidates = ['avc1.640029', 'avc1.4d0029', 'avc1.420029', 'avc1.640028', 'avc1.42001f'];
  for (const codec of candidates) {
    const config = {
      codec,
      width,
      height,
      bitrate: 10_000_000,
      framerate: fps
    };
    try {
      const res = await VideoEncoder.isConfigSupported(config);
      if (res && res.supported) return config;
    } catch {
      // Try next profile
    }
  }
  return null;
}

/**
 * Encode an array of stored 360° equirectangular image Blobs into a 360° MP4 Blob.
 *
 * @param {Array<{blob: Blob}>} frames - Ordered frames from IndexedDB
 * @param {number} fps - Target frame rate (e.g. 4, 8, 12, 24)
 * @param {function} onProgress - Callback (0..1)
 * @returns {Promise<Blob>}
 */
export async function encode360VideoMp4(frames, fps = 12, onProgress = () => {}) {
  if (!frames || frames.length < 2) {
    throw new Error('Pro 360° video potřebuješ alespoň 2 nafocené 360° snímky.');
  }

  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error(
      'Tvůj prohlížeč nepodporuje WebCodecs MP4 export. Otevři aplikaci v aktuálním Safari na iPhonu (iOS 16.4+) nebo Chrome.'
    );
  }

  const encoderConfig = await findSupportedH264Config(VIDEO_WIDTH, VIDEO_HEIGHT, fps);
  if (!encoderConfig) {
    throw new Error('Zařízení nepodporuje H.264 2048×1024 video kódování.');
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width: VIDEO_WIDTH,
      height: VIDEO_HEIGHT,
      frameRate: fps
    },
    fastStart: false // Keep moov after mdat so Spatial Media V2 injection never shifts chunk offsets
  });

  let encodeError = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      encodeError = err;
    }
  });

  encoder.configure(encoderConfig);

  const canvas = document.createElement('canvas');
  canvas.width = VIDEO_WIDTH;
  canvas.height = VIDEO_HEIGHT;
  const ctx = canvas.getContext('2d');

  const frameDurationUs = Math.round(1_000_000 / fps);

  for (let i = 0; i < frames.length; i++) {
    if (encodeError) throw encodeError;

    const bitmap = await createImageBitmap(frames[i].blob);
    ctx.drawImage(bitmap, 0, 0, VIDEO_WIDTH, VIDEO_HEIGHT);
    bitmap.close();

    const vf = new VideoFrame(canvas, {
      timestamp: i * frameDurationUs,
      duration: frameDurationUs
    });

    const isKeyFrame = i === 0 || i % Math.max(1, fps) === 0;
    encoder.encode(vf, { keyFrame: isKeyFrame });
    vf.close();

    onProgress(((i + 1) / frames.length) * 0.85);
    await new Promise((r) => setTimeout(r, 0));
  }

  await encoder.flush();
  encoder.close();
  if (encodeError) throw encodeError;

  muxer.finalize();
  onProgress(0.94);

  const rawMp4 = new Uint8Array(target.buffer);
  const spatialMp4 = injectSpatial360Mp4(rawMp4);
  onProgress(1);

  return new Blob([spatialMp4], { type: 'video/mp4' });
}
