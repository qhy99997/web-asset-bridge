function readUInt16BE(data, offset) {
  return ((data[offset] << 8) | data[offset + 1]) >>> 0;
}

function readUInt16LE(data, offset) {
  return (data[offset] | (data[offset + 1] << 8)) >>> 0;
}

function readUInt24LE(data, offset) {
  return (data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16)) >>> 0;
}

function readUInt32BE(data, offset) {
  return (
    ((data[offset] << 24) |
      (data[offset + 1] << 16) |
      (data[offset + 2] << 8) |
      data[offset + 3]) >>>
    0
  );
}

function readUInt32LE(data, offset) {
  return (
    (data[offset] |
      (data[offset + 1] << 8) |
      (data[offset + 2] << 16) |
      (data[offset + 3] << 24)) >>>
    0
  );
}

function matchAscii(data, offset, text) {
  if (offset + text.length > data.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (data[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function parsePng(data) {
  if (data.length < 24) return null;
  if (
    data[0] !== 137 ||
    data[1] !== 80 ||
    data[2] !== 78 ||
    data[3] !== 71 ||
    data[4] !== 13 ||
    data[5] !== 10 ||
    data[6] !== 26 ||
    data[7] !== 10
  ) {
    return null;
  }
  if (!matchAscii(data, 12, "IHDR")) return null;
  const width = readUInt32BE(data, 16);
  const height = readUInt32BE(data, 20);
  if (width === 0 || height === 0) return null;
  return { mimeType: "image/png", ext: ".png", width, height };
}

function parseGif(data) {
  if (data.length < 10) return null;
  if (!matchAscii(data, 0, "GIF87a") && !matchAscii(data, 0, "GIF89a")) {
    return null;
  }
  const width = readUInt16LE(data, 6);
  const height = readUInt16LE(data, 8);
  if (width === 0 || height === 0) return null;
  return { mimeType: "image/gif", ext: ".gif", width, height };
}

const JPEG_SOF_MARKERS = new Set([
  192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207
]);

function parseJpeg(data) {
  if (data.length < 4 || data[0] !== 255 || data[1] !== 216) return null;
  let offset = 2;
  while (offset + 1 < data.length) {
    if (data[offset] !== 255) {
      offset++;
      continue;
    }
    while (offset < data.length && data[offset] === 255) offset++;
    if (offset >= data.length) break;
    const marker = data[offset++];
    if (marker === 0 || marker === 1 || (marker >= 208 && marker <= 217)) {
      if (marker === 217) break;
      continue;
    }
    if (offset + 2 > data.length) break;
    const segmentLength = readUInt16BE(data, offset);
    if (segmentLength < 2 || offset + segmentLength > data.length) break;
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segmentLength < 7 || offset + 7 > data.length) return null;
      const height = readUInt16BE(data, offset + 3);
      const width = readUInt16BE(data, offset + 5);
      if (width === 0 || height === 0) return null;
      return { mimeType: "image/jpeg", ext: ".jpg", width, height };
    }
    if (marker === 218) break;
    offset += segmentLength;
  }
  return null;
}

function parseWebp(data) {
  if (data.length < 30) return null;
  if (!matchAscii(data, 0, "RIFF") || !matchAscii(data, 8, "WEBP")) return null;
  if (matchAscii(data, 12, "VP8X")) {
    const width = readUInt24LE(data, 24) + 1;
    const height = readUInt24LE(data, 27) + 1;
    if (width === 0 || height === 0) return null;
    return { mimeType: "image/webp", ext: ".webp", width, height };
  }
  if (matchAscii(data, 12, "VP8L")) {
    if (data.length < 25 || data[20] !== 47) return null;
    const bits = readUInt32LE(data, 21);
    const width = (bits & 16383) + 1;
    const height = ((bits >>> 14) & 16383) + 1;
    if (width === 0 || height === 0) return null;
    return { mimeType: "image/webp", ext: ".webp", width, height };
  }
  if (matchAscii(data, 12, "VP8 ")) {
    if (data.length < 30) return null;
    if (data[23] !== 157 || data[24] !== 1 || data[25] !== 42) return null;
    const width = readUInt16LE(data, 26) & 16383;
    const height = readUInt16LE(data, 28) & 16383;
    if (width === 0 || height === 0) return null;
    return { mimeType: "image/webp", ext: ".webp", width, height };
  }
  return null;
}

export function inspectImageBytes(data) {
  return parsePng(data) ?? parseJpeg(data) ?? parseWebp(data) ?? parseGif(data);
}

export function getMimeForExtension(ext) {
  switch (ext.toLowerCase()) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".wav":
      return "audio/wav";
    case ".m4a":
      return "audio/mp4";
    case ".mp3":
      return "audio/mpeg";
    case ".ogg":
      return "audio/ogg";
    case ".flac":
      return "audio/flac";
    default:
      return "application/octet-stream";
  }
}
