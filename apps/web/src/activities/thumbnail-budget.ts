// Leave room for explicit Share previews in the API's 100/minute visitor bucket.
// Count requests across both overviews without retaining any route or account data.
const requests: number[] = [];
export function takeThumbnailSlot(now = performance.now()): boolean {
  while (requests[0] !== undefined && requests[0] <= now - 60_000) requests.shift();
  if (requests.length >= 60) return false;
  requests.push(now);
  return true;
}
