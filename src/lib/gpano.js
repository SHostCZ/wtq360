/**
 * GPano XMP Metadata Injector for Real 360° Equirectangular JPEGs
 * Makes Google Photos, Apple Photos (synced to Google Photos), Facebook,
 * and 360° viewers recognize the JPEG as an interactive Photo Sphere.
 */

const XMP_HEADER = 'http://ns.adobe.com/xap/1.0/\0';

export function buildGpanoXmpXml(width, height, headingDeg = 0) {
  const w = Math.round(width);
  const h = Math.round(height);
  const heading = Number.isFinite(headingDeg) ? headingDeg.toFixed(1) : '0.0';

  return (
    `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>` +
    `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="WTQ 360">` +
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
    `<rdf:Description rdf:about="" ` +
    `xmlns:GPano="http://ns.google.com/photos/1.0/panorama/" ` +
    `GPano:UsePanoramaViewer="True" ` +
    `GPano:CaptureSoftware="WTQ 360" ` +
    `GPano:StitchingSoftware="WTQ 360" ` +
    `GPano:ProjectionType="equirectangular" ` +
    `GPano:PoseHeadingDegrees="${heading}" ` +
    `GPano:PosePitchDegrees="0.0" ` +
    `GPano:PoseRollDegrees="0.0" ` +
    `GPano:InitialViewHeadingDegrees="0" ` +
    `GPano:InitialViewPitchDegrees="0" ` +
    `GPano:InitialViewRollDegrees="0" ` +
    `GPano:CroppedAreaLeftPixels="0" ` +
    `GPano:CroppedAreaTopPixels="0" ` +
    `GPano:CroppedAreaImageWidthPixels="${w}" ` +
    `GPano:CroppedAreaImageHeightPixels="${h}" ` +
    `GPano:FullPanoWidthPixels="${w}" ` +
    `GPano:FullPanoHeightPixels="${h}" />` +
    `</rdf:RDF>` +
    `</x:xmpmeta>` +
    `<?xpacket end="w"?>`
  );
}

/**
 * Injects an APP1 XMP segment with GPano tags into a JPEG Uint8Array.
 * Inserts immediately after SOI (0xFF 0xD8), or after APP0 (JFIF) if present.
 */
export function injectGpanoMetadata(jpegBytes, width, height, headingDeg = 0) {
  if (!(jpegBytes instanceof Uint8Array)) {
    throw new TypeError('jpegBytes must be a Uint8Array');
  }
  if (jpegBytes.length < 4 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) {
    throw new Error('Invalid JPEG data (missing SOI marker 0xFFD8)');
  }

  const encoder = new TextEncoder();
  const payload = encoder.encode(XMP_HEADER + buildGpanoXmpXml(width, height, headingDeg));
  const segmentLen = payload.length + 2; // length includes the 2 length bytes

  if (segmentLen > 0xffff) {
    throw new Error('XMP payload exceeds JPEG APP1 segment limit');
  }

  // Build APP1 marker: 0xFF 0xE1 [lenHi lenLo] [payload]
  const app1 = new Uint8Array(4 + payload.length);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1[2] = (segmentLen >> 8) & 0xff;
  app1[3] = segmentLen & 0xff;
  app1.set(payload, 4);

  // Determine insertion offset: right after APP0 (0xFFE0) if present, else right after SOI (offset 2)
  let insertOffset = 2;
  if (jpegBytes[2] === 0xff && jpegBytes[3] === 0xe0 && jpegBytes.length >= 6) {
    const app0Len = (jpegBytes[4] << 8) | jpegBytes[5];
    if (2 + 2 + app0Len <= jpegBytes.length) {
      insertOffset = 4 + app0Len;
    }
  }

  const out = new Uint8Array(jpegBytes.length + app1.length);
  out.set(jpegBytes.subarray(0, insertOffset), 0);
  out.set(app1, insertOffset);
  out.set(jpegBytes.subarray(insertOffset), insertOffset + app1.length);
  return out;
}

/**
 * Convenience helper: converts a JPEG Blob into a GPano-tagged JPEG Blob.
 */
export async function injectGpanoIntoBlob(jpegBlob, width, height, headingDeg = 0) {
  const buf = await jpegBlob.arrayBuffer();
  const tagged = injectGpanoMetadata(new Uint8Array(buf), width, height, headingDeg);
  return new Blob([tagged], { type: 'image/jpeg' });
}
