/**
 * The server's time, estimated from the Date header of API answers. "Online" compares server
 * timestamps with now, so a wrong clock on the viewer's computer must not decide it. Until an answer
 * with a usable header has arrived, this is the computer's own time.
 */
const MAX_ROUND_TRIP_MS = 10_000;

let offsetMs = 0;

/** `sentAt` and `receivedAt` are this computer's clock around the request. */
export function recordServerDate(header: string | null, sentAt: number, receivedAt: number): void {
  const date = header ? Date.parse(header) : NaN;
  const roundTrip = receivedAt - sentAt;
  // Slow answers say too little about when the header was written; negative means the clock was changed.
  if (!Number.isFinite(date) || roundTrip < 0 || roundTrip > MAX_ROUND_TRIP_MS) return;
  // The header has whole seconds, so it is half a second behind on average.
  offsetMs = date + 500 - (sentAt + roundTrip / 2);
}

export const serverNow = (): number => Date.now() + offsetMs;
