export class RateLimiter {
  private buckets = new Map<string, { count: number; resetAt: number }>()

  constructor(private windowMs: number, private maximum: number) {}

  take(key: string, now = Date.now()): boolean {
    const bucket = this.buckets.get(key)
    if (!bucket || now >= bucket.resetAt) {
      if (this.buckets.size >= 10000) {
        for (const [identity, entry] of this.buckets) if (now >= entry.resetAt) this.buckets.delete(identity)
        if (!bucket && this.buckets.size >= 10000) return false
      }
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs })
      return true
    }
    if (bucket.count >= this.maximum) return false
    bucket.count += 1
    return true
  }
}
