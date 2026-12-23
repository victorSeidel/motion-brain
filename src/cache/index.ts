export interface Cache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T, ttl?: number): void;
  delete(key: string): void;
  clear(): void;
  size: number;
}
export class MemoryCache<T> implements Cache<T> {
  private items = new Map<
    string,
    {
      value: T;
      expires: number;
    }
  >();
  constructor(
    private limit = 10000,
    private ttl = 60000,
  ) {}
  get size() {
    return this.items.size;
  }
  get(key: string) {
    const item = this.items.get(key);
    if (!item) return;
    if (item.expires <= Date.now()) {
      this.items.delete(key);
      return;
    }
    this.items.delete(key);
    this.items.set(key, item);
    return item.value;
  }
  set(key: string, value: T, ttl = this.ttl) {
    this.items.delete(key);
    if (this.items.size >= this.limit)
      this.items.delete(this.items.keys().next().value!);
    this.items.set(key, { value, expires: Date.now() + ttl });
  }
  delete(key: string) {
    this.items.delete(key);
  }
  clear() {
    this.items.clear();
  }
  cleanup() {
    for (const [k, v] of this.items)
      if (v.expires <= Date.now()) this.items.delete(k);
  }
}
