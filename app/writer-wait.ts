// The adapter already retries short conflicts during the original handshake.
// Probe more frequently around the observed one-minute Codex unload delay.
export function writerDelay(seconds: number) {
  if (seconds < 10) return 2;
  if (seconds < 55) return Math.min(5, 55 - seconds);
  return seconds < 70 ? 1 : 15;
}

export function writerWait(now: number) {
  let next = 2;
  return (time: number, busy: boolean) => {
    const seconds = Math.max(0, Math.floor((time - now) / 1000));
    const probe = !busy && seconds >= next;
    if (probe) next = seconds + writerDelay(seconds);
    return { seconds, probe };
  };
}
