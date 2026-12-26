function readUInt16LE(data, offset) {
  return (data[offset] | (data[offset + 1] << 8)) >>> 0;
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

function readAscii(data, offset, length) {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(data[offset + i]);
  }
  return out;
}

function isPrintableAscii4(data, offset) {
  if (offset + 4 > data.length) return false;
  for (let i = 0; i < 4; i++) {
    const code = data[offset + i];
    if (code < 32 || code > 126) return false;
  }
  return true;
}

function roundDurationSec(seconds) {
  return Math.round(seconds * 1e3) / 1e3;
}

const MAX_WAV_CHUNKS = 1024;
const VALID_WAV_AUDIO_FORMATS = new Set([1, 3, 65534]);

function parseWav(data) {
  if (data.length < 12) return null;
  if (!matchAscii(data, 0, "RIFF") || !matchAscii(data, 8, "WAVE")) return null;

  let hasValidFmt = false;
  let seenData = false;
  let sampleRate;
  let channels;
  let byteRate;
  let bitsPerSample;
  let dataSize;
  let offset = 12;
  let chunkCount = 0;

  while (offset + 8 <= data.length && chunkCount < MAX_WAV_CHUNKS) {
    chunkCount++;
    const chunkSize = readUInt32LE(data, offset + 4);
    const payloadOffset = offset + 8;

    if (matchAscii(data, offset, "fmt ")) {
      if (chunkSize >= 16 && payloadOffset + 16 <= data.length) {
        const audioFormat = readUInt16LE(data, payloadOffset);
        const parsedChannels = readUInt16LE(data, payloadOffset + 2);
        const parsedSampleRate = readUInt32LE(data, payloadOffset + 4);
        const parsedByteRate = readUInt32LE(data, payloadOffset + 8);
        const parsedBitsPerSample = readUInt16LE(data, payloadOffset + 14);
        if (
          VALID_WAV_AUDIO_FORMATS.has(audioFormat) &&
          parsedChannels > 0 &&
          parsedSampleRate > 0 &&
          parsedBitsPerSample > 0
        ) {
          hasValidFmt = true;
          channels = parsedChannels;
          sampleRate = parsedSampleRate;
          if (parsedByteRate > 0) byteRate = parsedByteRate;
          bitsPerSample = parsedBitsPerSample;
        }
      }
    } else if (matchAscii(data, offset, "data")) {
      seenData = true;
      if (chunkSize !== 0 && chunkSize !== 4294967295) {
        const clamped = Math.min(chunkSize, Math.max(0, data.length - payloadOffset));
        if (clamped > 0) dataSize = clamped;
      }
    }

    if (hasValidFmt && seenData) break;

    const paddedSize = chunkSize + (chunkSize & 1);
    if (chunkSize > data.length - payloadOffset || paddedSize > data.length - payloadOffset) {
      break;
    }
    const nextOffset = payloadOffset + paddedSize;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  if (!hasValidFmt) return null;

  const result = { mimeType: "audio/wav", ext: ".wav" };
  if (sampleRate !== undefined) result.sampleRate = sampleRate;
  if (channels !== undefined) result.channels = channels;
  if (bitsPerSample !== undefined) result.bitsPerSample = bitsPerSample;
  if (byteRate !== undefined && byteRate > 0 && dataSize !== undefined) {
    result.durationSec = roundDurationSec(dataSize / byteRate);
  }
  return result;
}

const MP4_AUDIO_BRANDS = new Set([
  "M4A ",
  "M4B ",
  "M4P ",
  "mp42",
  "isom",
  "mp41",
  "iso2",
  "dash"
]);

function parseM4a(data) {
  if (data.length < 12) return null;
  const boxSize = readUInt32BE(data, 0);
  if (boxSize < 12 || !matchAscii(data, 4, "ftyp")) return null;
  if (!isPrintableAscii4(data, 8)) return null;
  const majorBrand = readAscii(data, 8, 4);
  if (MP4_AUDIO_BRANDS.has(majorBrand)) {
    return { mimeType: "audio/mp4", ext: ".m4a" };
  }
  const boxEnd = Math.min(boxSize, data.length);
  for (let offset = 16; offset + 4 <= boxEnd; offset += 4) {
    const compatBrand = readAscii(data, offset, 4);
    if (MP4_AUDIO_BRANDS.has(compatBrand)) {
      return { mimeType: "audio/mp4", ext: ".m4a" };
    }
  }
  return null;
}

function parseFlac(data) {
  if (data.length < 4 || !matchAscii(data, 0, "fLaC")) return null;
  const result = { mimeType: "audio/flac", ext: ".flac" };
  if (data.length >= 42) {
    const blockType = data[4] & 127;
    const blockLength = (data[5] << 16) | (data[6] << 8) | data[7];
    if (blockType === 0 && blockLength === 34) {
      const s = 8;
      const b0 = data[s + 10];
      const b1 = data[s + 11];
      const b2 = data[s + 12];
      const b3 = data[s + 13];
      const sampleRate = ((b0 << 12) | (b1 << 4) | (b2 >>> 4)) >>> 0;
      const channels = ((b2 >>> 1) & 7) + 1;
      const bitsPerSample = (((b2 & 1) << 4) | (b3 >>> 4)) + 1;
      const totalSamplesHigh = b3 & 15;
      const totalSamplesLow = readUInt32BE(data, s + 14);
      const totalSamples = totalSamplesHigh * 4294967296 + totalSamplesLow;
      if (sampleRate > 0) result.sampleRate = sampleRate;
      if (channels > 0) result.channels = channels;
      if (bitsPerSample > 0) result.bitsPerSample = bitsPerSample;
      if (sampleRate > 0 && totalSamples > 0) {
        result.durationSec = roundDurationSec(totalSamples / sampleRate);
      }
    }
  }
  return result;
}

function parseOgg(data) {
  if (data.length < 5) return null;
  if (!matchAscii(data, 0, "OggS") || data[4] !== 0) return null;
  return { mimeType: "audio/ogg", ext: ".ogg" };
}

function parseMp3(data) {
  if (
    data.length >= 10 &&
    matchAscii(data, 0, "ID3") &&
    (data[3] === 2 || data[3] === 3 || data[3] === 4) &&
    data[4] < 255 &&
    data[6] < 128 &&
    data[7] < 128 &&
    data[8] < 128 &&
    data[9] < 128
  ) {
    return { mimeType: "audio/mpeg", ext: ".mp3" };
  }
  if (data.length >= 4 && data[0] === 255 && (data[1] & 224) === 224) {
    const version = (data[1] >>> 3) & 3;
    const layer = (data[1] >>> 1) & 3;
    const bitrateIndex = (data[2] >>> 4) & 15;
    const sampleRateIndex = (data[2] >>> 2) & 3;
    if (version !== 1 && layer !== 0 && bitrateIndex !== 15 && sampleRateIndex !== 3) {
      return { mimeType: "audio/mpeg", ext: ".mp3" };
    }
  }
  return null;
}

export function inspectAudioBytes(data) {
  return parseWav(data) ?? parseM4a(data) ?? parseFlac(data) ?? parseOgg(data) ?? parseMp3(data);
}
