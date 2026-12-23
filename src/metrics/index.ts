export class Metrics {
  counters: Record<string, number> = {};
  samples: Record<string, number[]> = {};
  started = performance.now();
  private buckets: { second: number; counts: Record<string, number> }[] = [];
  inc(name: string, n = 1) {
    this.counters[name] = (this.counters[name] ?? 0) + n;
    const second = Math.floor(performance.now() / 1000);
    let bucket = this.buckets[this.buckets.length - 1];
    if (!bucket || bucket.second !== second) {
      bucket = { second, counts: {} };
      this.buckets.push(bucket);
      if (this.buckets.length > 10) this.buckets.shift();
    }
    bucket.counts[name] = (bucket.counts[name] ?? 0) + n;
  }
  rates() {
    const current = Math.floor(performance.now() / 1000);
    const window = this.buckets.filter(
      (b) => b.second < current && b.second >= current - 5,
    );
    const seconds = Math.min(
      5,
      Math.floor((performance.now() - this.started) / 1000),
    );
    const totals: Record<string, number> = {};
    for (const bucket of window)
      for (const [key, value] of Object.entries(bucket.counts))
        totals[key] = (totals[key] ?? 0) + value;
    return {
      windowSeconds: seconds,
      perSecond: Object.fromEntries(
        Object.entries(totals).map(([k, v]) => [k, seconds ? v / seconds : 0]),
      ),
    };
  }
  observe(name: string, n: number) {
    const s = (this.samples[name] ??= []);
    s.push(n);
    if (s.length > 512) s.shift();
  }
  snapshot() {
    return {
      counters: { ...this.counters },
      rates: this.rates(),
      latency: Object.fromEntries(
        Object.entries(this.samples).map(([k, v]) => {
          const a = [...v].sort((x, y) => x - y);
          return [
            k,
            {
              count: a.length,
              average: a.reduce((x, y) => x + y, 0) / a.length,
              p50: a[Math.floor(a.length * 0.5)],
              p95: a[Math.floor(a.length * 0.95)],
              p99: a[Math.floor(a.length * 0.99)],
            },
          ];
        }),
      ),
      uptimeSeconds: (performance.now() - this.started) / 1000,
      memory: process.memoryUsage(),
      cpu: process.cpuUsage(),
    };
  }
  prometheus() {
    return (
      Object.entries(this.counters)
        .map(([k, v]) => `motion_brain_${k} ${v}`)
        .join("\n") + "\n"
    );
  }
}
