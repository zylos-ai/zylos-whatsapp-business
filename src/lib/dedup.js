export const MESSAGE_DEDUP_TTL_MS = 5 * 60 * 1000;
export const MESSAGE_DEDUP_SWEEP_INTERVAL_MS = 60 * 1000;
export const MESSAGE_DEDUP_SWEEP_THRESHOLD = 200;

export function createDeduper({
  ttlMs = MESSAGE_DEDUP_TTL_MS,
  sweepThreshold = MESSAGE_DEDUP_SWEEP_THRESHOLD,
  now = () => Date.now()
} = {}) {
  const seen = new Map();

  function isExpired(timestamp, currentTime) {
    return currentTime - timestamp > ttlMs;
  }

  function isDuplicate(id) {
    if (!id) return false;
    const currentTime = now();
    const timestamp = seen.get(String(id));
    if (timestamp === undefined) return false;
    if (isExpired(timestamp, currentTime)) {
      seen.delete(String(id));
      return false;
    }
    return true;
  }

  function markSeen(id) {
    if (!id) return;
    const currentTime = now();
    seen.set(String(id), currentTime);
    if (seen.size > sweepThreshold) {
      sweepExpired(currentTime);
    }
  }

  function sweepExpired(currentTime = now()) {
    for (const [id, timestamp] of seen) {
      if (isExpired(timestamp, currentTime)) {
        seen.delete(id);
      }
    }
  }

  function size() {
    return seen.size;
  }

  return {
    isDuplicate,
    markSeen,
    sweepExpired,
    size
  };
}

export function startDedupPruneTimer(deduper, intervalMs = MESSAGE_DEDUP_SWEEP_INTERVAL_MS) {
  const timer = setInterval(() => {
    deduper.sweepExpired();
  }, intervalMs);
  timer.unref?.();
  return timer;
}
