import { createHash } from "node:crypto";

export interface Segment {
  from: number;
  /** Exclusive. */
  to: number;
}

export interface SegmentLimits {
  min: number;
  average: number;
  max: number;
}

export function limitsFor(framesPerSecond: number, seconds = 1): SegmentLimits {
  const average = Math.max(4, Math.round(framesPerSecond * seconds));
  return { min: Math.max(2, Math.round(average / 2)), average, max: average * 2 };
}

/**
 * Content-defined chunking over frame fingerprints.
 *
 * Cutting every N frames would shift every later cut when one frame is inserted, and nothing after an
 * edit could be reused. Here a cut depends only on the fingerprints next to it, so after an insertion
 * or deletion the cuts line up again within a segment or two and the rest of the video is reused as is.
 */
export function segmentFrames(hashes: string[], limits: SegmentLimits): Segment[] {
  const { min, average, max } = limits;
  // After `min` frames, a cut every (average - min) candidates on average.
  const threshold = Math.floor(0x100000000 / Math.max(1, average - min));
  const segments: Segment[] = [];
  let from = 0;
  for (let i = 1; i < hashes.length; i++) {
    const length = i - from;
    if (length < min) continue;
    // Inside a still hold there is nothing to anchor a cut to, so only a change of content is a candidate.
    const cut =
      length >= max ||
      (hashes[i] !== hashes[i - 1] &&
        createHash("sha256").update(`${hashes[i - 1]}>${hashes[i]}`).digest().readUInt32BE(0) < threshold);
    if (cut) {
      segments.push({ from, to: i });
      from = i;
    }
  }
  if (hashes.length > from) segments.push({ from, to: hashes.length });
  return segments;
}
