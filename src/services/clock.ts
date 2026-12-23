/** Optional Cristian-style offset estimate. It is not a one-way network measurement. */
export class ClockOffsetEstimator {
  private samples: {
    offsetMs: number;
    uncertaintyMs: number;
    rttMs: number;
  }[] = [];
  add(
    localSendWallMs: number,
    localReceiveWallMs: number,
    serverWallMs: number,
    monotonicRttMs: number,
  ) {
    if (
      ![
        localSendWallMs,
        localReceiveWallMs,
        serverWallMs,
        monotonicRttMs,
      ].every(Number.isFinite) ||
      monotonicRttMs < 0
    )
      return;
    // A wall-clock jump makes this exchange unusable.
    if (Math.abs(localReceiveWallMs - localSendWallMs - monotonicRttMs) > 100)
      return;
    this.samples.push({
      offsetMs: serverWallMs - (localSendWallMs + localReceiveWallMs) / 2,
      uncertaintyMs: monotonicRttMs / 2 + 1,
      rttMs: monotonicRttMs,
    });
    if (this.samples.length > 16) this.samples.shift();
  }
  estimate() {
    if (this.samples.length < 3) return null;
    const best = [...this.samples].sort((a, b) => a.rttMs - b.rttMs)[0];
    return {
      ...best,
      samples: this.samples.length,
      assumption:
        "Approximately symmetric path and stable clocks; uncertainty is an estimate, not a guaranteed bound.",
    };
  }
}
