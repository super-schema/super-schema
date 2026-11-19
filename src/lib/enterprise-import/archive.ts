/**
 * The expansion guard of an uploaded workbook (spec §5: 10 MB). An .xlsx is a zip archive, and the parser loads every part of it in full: a
 * few megabytes of deflated data can inflate to gigabytes. This reads the archive's own directory and inflates each deflated part under a
 * per-part cap (Node's `maxOutputLength`), so a workbook whose parts would expand past the limits is refused before the parser sees it.
 * Pure: `node:zlib` only, no database.
 */
import { inflateRawSync } from "node:zlib";

/** The unpacked size the parser may materialize: the whole archive, and each part. */
export const MAX_UNPACKED_BYTES = 100 * 1024 * 1024;
export const MAX_UNPACKED_PART_BYTES = 50 * 1024 * 1024;

export interface ArchiveLimits {
  total: number;
  part: number;
}

/** Why the archive is refused: it is not a zip the parser can read, or its parts expand past the limits. */
export interface ArchiveProblem {
  reason: "not_readable" | "too_large";
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_HEADER = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const END_RECORD_SIZE = 22;
const MAX_ZIP_COMMENT = 0xffff;

function findEndRecord(buf: Buffer): number {
  const floor = Math.max(0, buf.length - END_RECORD_SIZE - MAX_ZIP_COMMENT);
  for (let i = buf.length - END_RECORD_SIZE; i >= floor; i -= 1) {
    if (buf.readUInt32LE(i) === END_OF_CENTRAL_DIRECTORY) return i;
  }
  return -1;
}

/** Null when every part of the archive fits the limits; otherwise why it does not. Zip64 archives are refused (an .xlsx does not need one). */
export function workbookExpansionProblem(
  bytes: Uint8Array,
  limits: ArchiveLimits = { total: MAX_UNPACKED_BYTES, part: MAX_UNPACKED_PART_BYTES },
): ArchiveProblem | null {
  const notReadable: ArchiveProblem = { reason: "not_readable" };
  const tooLarge: ArchiveProblem = { reason: "too_large" };
  try {
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const end = findEndRecord(buf);
    if (end < 0) return notReadable;
    const count = buf.readUInt16LE(end + 10);
    const directoryOffset = buf.readUInt32LE(end + 16);
    if (count === 0xffff || directoryOffset === 0xffffffff) return notReadable;

    let entryAt = directoryOffset;
    let total = 0;
    for (let k = 0; k < count; k += 1) {
      if (buf.readUInt32LE(entryAt) !== CENTRAL_HEADER) return notReadable;
      const method = buf.readUInt16LE(entryAt + 10);
      const compressedSize = buf.readUInt32LE(entryAt + 20);
      const nameLength = buf.readUInt16LE(entryAt + 28);
      const extraLength = buf.readUInt16LE(entryAt + 30);
      const commentLength = buf.readUInt16LE(entryAt + 32);
      const localAt = buf.readUInt32LE(entryAt + 42);
      entryAt += 46 + nameLength + extraLength + commentLength;

      if (buf.readUInt32LE(localAt) !== LOCAL_HEADER) return notReadable;
      const dataAt = localAt + 30 + buf.readUInt16LE(localAt + 26) + buf.readUInt16LE(localAt + 28);
      const data = buf.subarray(dataAt, dataAt + compressedSize);
      if (data.length !== compressedSize) return notReadable;

      let size: number;
      if (method === 0) {
        size = data.length;
      } else if (method === 8) {
        try {
          size = inflateRawSync(data, { maxOutputLength: limits.part }).length;
        } catch (e) {
          if ((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") return tooLarge;
          return notReadable;
        }
      } else {
        return notReadable;
      }
      if (size > limits.part) return tooLarge;
      total += size;
      if (total > limits.total) return tooLarge;
    }
    return null;
  } catch {
    return notReadable;
  }
}
