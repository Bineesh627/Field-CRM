import { writeFileSync } from 'node:fs';

/** The QR code of "AST-000001": 21 rows of 21 squares, one bit each. */
const CODE = [
  0x1fc57f, 0x104141, 0x17545d, 0x17415d, 0x174b5d, 0x104e41, 0x1fd57f, 0x1400, 0x1df5c4, 0x1ba98, 0x4425b,
  0x32fa0, 0x1d429d, 0x1892, 0x1fd957, 0x1050ab, 0x175590, 0x174a96, 0x1756dd, 0x1053aa, 0x1fda5b,
];

/** Writes a short film of the code, which Chromium can play in place of a camera (YUV4MPEG2). */
export function filmOfCode(file: string): void {
  const [width, height, square] = [640, 480, 12];
  const [left, top] = [(width - 21 * square) / 2, (height - 21 * square) / 2];
  const light = Buffer.alloc(width * height, 235);
  CODE.forEach((bits, row) => {
    for (let column = 0; column < 21; column++) {
      if (!((bits >> (20 - column)) & 1)) continue;
      for (let y = 0; y < square; y++) {
        const from = (top + row * square + y) * width + left + column * square;
        light.fill(16, from, from + square);
      }
    }
  });
  const frame = Buffer.concat([Buffer.from('FRAME\n'), light, Buffer.alloc((width * height) / 2, 128)]);
  writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\n`), ...Array<Buffer>(5).fill(frame)]));
}
