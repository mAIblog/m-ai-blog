import { describe, expect, it } from 'vite-plus/test';
import { coveredCodePoints } from './cmap.ts';

/** A font with only a cmap table: format 4, A-C mapped to glyphs 1-3, then the 0xFFFF segment. */
function tinyFont(): ArrayBuffer {
  const sub = [
    4,
    32,
    0, // format, length, language
    4,
    0,
    0,
    0, // segCountX2 (2 segments), searchRange, entrySelector, rangeShift
    0x43,
    0xffff, // endCode
    0, // reservedPad
    0x41,
    0xffff, // startCode
    1 - 0x41,
    1, // idDelta
    0,
    0, // idRangeOffset
  ];
  const cmapLength = 4 + 8 + sub.length * 2;
  const buffer = new ArrayBuffer(12 + 16 + cmapLength);
  const view = new DataView(buffer);
  view.setUint16(4, 1); // numTables
  view.setUint32(12, 0x636d6170); // 'cmap'
  view.setUint32(12 + 8, 28); // offset
  view.setUint32(12 + 12, cmapLength);
  const cmap = 28;
  view.setUint16(cmap + 2, 1); // one subtable
  view.setUint16(cmap + 4, 3); // platform: Windows
  view.setUint16(cmap + 6, 1); // encoding: Unicode BMP
  view.setUint32(cmap + 8, 12); // subtable offset
  sub.forEach((value, i) => view.setUint16(cmap + 12 + i * 2, value & 0xffff));
  return buffer;
}

describe('coveredCodePoints', () => {
  it('reads the code points of a format 4 subtable', () => {
    const covered = coveredCodePoints(tinyFont());
    expect([...covered].sort((a, b) => a - b)).toEqual([0x41, 0x42, 0x43]);
  });
});
