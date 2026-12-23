import { createClient } from "redis";
/** Async shared-cache and pub/sub building block. Distributed sessions still require a shared repository. */
export class RedisAdapter {
  private client;
  private subscriber;
  constructor(url: string) {
    this.client = createClient({ url });
    this.subscriber = this.client.duplicate();
  }
  async connect() {
    await Promise.all([this.client.connect(), this.subscriber.connect()]);
  }
  async get<T>(key: string): Promise<T | null> {
    const v = await this.client.get(key);
    return v ? (JSON.parse(v) as T) : null;
  }
  async set(key: string, value: unknown, ttlMs: number) {
    await this.client.set(key, JSON.stringify(value), { PX: ttlMs });
  }
  async delete(key: string) {
    await this.client.del(key);
  }
  async publish(channel: string, value: unknown) {
    await this.client.publish(channel, JSON.stringify(value));
  }
  async subscribe(channel: string, fn: (v: unknown) => void) {
    await this.subscriber.subscribe(channel, (v) => fn(JSON.parse(v)));
  }
  async close() {
    await Promise.all([this.client.quit(), this.subscriber.quit()]);
  }
}
