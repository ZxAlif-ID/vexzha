// Clean-room binary MP4 (mvhd/tkhd/mdhd) and WebM EBML Duration patcher for MediaRecorder output

export function patchMediaDuration(bytes, durationSec, mimeType = '') {
  const b = bytes instanceof Uint8Array ? new Uint8Array(bytes) : new Uint8Array(bytes || []);
  if (!b.length || !Number.isFinite(durationSec) || durationSec <= 0) return b;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);

  // WebM / Matroska EBML header (0x1A 0x45 0xDF 0xA3)
  if (b.length > 16 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    // Search Info segment timestamp duration element ID 0x44 0x89
    for (let i = 4; i < Math.min(b.length - 8, 4096); i++) {
      if (b[i] === 0x44 && b[i + 1] === 0x89) {
        const sizeByte = b[i + 2];
        if (sizeByte === 0x84 && i + 7 <= b.length) {
          view.setFloat32(i + 3, durationSec * 1000, false);
          return b;
        }
        if (sizeByte === 0x88 && i + 11 <= b.length) {
          view.setFloat64(i + 3, durationSec * 1000, false);
          return b;
        }
      }
    }
    return b;
  }

  // ISO BMFF (MP4): walk top-level boxes cleanly inside moov -> mvhd / mdhd / tkhd
  const patchBox = (start, end) => {
    let pos = start;
    while (pos + 8 <= end) {
      const boxSize = view.getUint32(pos, false);
      if (boxSize < 8 || pos + boxSize > end) break;
      const type = String.fromCharCode(b[pos + 4], b[pos + 5], b[pos + 6], b[pos + 7]);
      if (type === 'moov' || type === 'trak' || type === 'mdia') {
        patchBox(pos + 8, pos + boxSize);
      } else if (type === 'mvhd' && pos + 24 <= end) {
        const ver = b[pos + 8];
        if (ver === 0 && pos + 28 <= end) {
          const timescale = view.getUint32(pos + 20, false) || 1000;
          view.setUint32(pos + 24, Math.round(durationSec * timescale), false);
        }
      } else if ((type === 'tkhd' || type === 'mdhd') && pos + 28 <= end) {
        const ver = b[pos + 8];
        if (ver === 0 && type === 'mdhd') {
          const timescale = view.getUint32(pos + 20, false) || 1000;
          view.setUint32(pos + 24, Math.round(durationSec * timescale), false);
        } else if (ver === 0 && type === 'tkhd' && pos + 32 <= end) {
          view.setUint32(pos + 28, Math.round(durationSec * 1000), false);
        }
      }
      pos += boxSize;
    }
  };

  if (mimeType.includes('mp4') || (b.length > 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70)) {
    patchBox(0, b.length);
  }
  return b;
}
