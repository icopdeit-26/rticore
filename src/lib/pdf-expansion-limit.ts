import { inflateSync } from 'node:zlib';

const MAX_PDF_STREAM_BYTES = 64 * 1024 * 1024;
const MAX_PDF_TOTAL_BYTES = 192 * 1024 * 1024;

/**
 * pdf.js expands a compressed stream completely before using it. Measure each stream first, with a
 * hard output cap, so a small upload cannot exhaust the memory of the shared hosting process.
 * Server only: the browser imports scoping-upload.ts for local previews and has no node:zlib.
 * Unreadable or non-Flate streams are left to the PDF parser. Heuristic, not a full PDF parser.
 */
export function assertPdfExpansionLimit(bytes: Uint8Array, perStream = MAX_PDF_STREAM_BYTES, total = MAX_PDF_TOTAL_BYTES): void {
  const pdf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let expanded = 0, at = 0;
  const measure = (data: Buffer, depth: number): void => {
    if (data.length < 2 || (data[0] & 0x0f) !== 8 || ((data[0] << 8) | data[1]) % 31 !== 0) return;
    let output: Buffer;
    try {
      output = inflateSync(data, { maxOutputLength: perStream });
    } catch (error) {
      if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw new Error('Isi PDF terlalu besar untuk diproses.');
      return;
    }
    expanded += output.length;
    if (expanded > total) throw new Error('Isi PDF terlalu besar untuk diproses.');
    if (depth < 2) measure(output, depth + 1);
  };
  while ((at = pdf.indexOf('stream', at)) !== -1) {
    if (pdf.subarray(Math.max(0, at - 3), at).toString('latin1') === 'end') { at += 6; continue; }
    let start = at + 6;
    if (pdf[start] === 13) start++;
    if (pdf[start] === 10) start++;
    const end = pdf.indexOf('endstream', start);
    measure(pdf.subarray(start, end === -1 ? pdf.length : end), 0);
    at = end === -1 ? pdf.length : end + 9;
  }
}
