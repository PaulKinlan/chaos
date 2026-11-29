// Simple in-memory rate limiter for the relay server
// Tracks requests per key per sliding window

export interface WindowEntry {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private windows: Map<string, WindowEntry>;
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;
  private lastCleanup = Date.now();

  constructor(options?: {
    windows?: Map<string, WindowEntry>;
    autoCleanup?: boolean;
  }) {
    this.windows = options?.windows ?? new Map();
    if (options?.autoCleanup) {
      // Optional periodic cleanup for long-lived callers
      this.cleanupInterval = setInterval(() => this.cleanup(), 5 * 60_000);
    }
  }

  /**
   * Check if a request is allowed under the rate limit.
   * Returns true if allowed, false if rate limited.
   *
   * @param key - The rate limit key (e.g. IP address, userId, channelId)
   * @param limit - Max requests allowed in the window
   * @param windowMs - Window duration in milliseconds
   */
  check(key: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    if (now - this.lastCleanup >= 60_000 || this.windows.size > 2000) {
      this.cleanup(now);
    }
    const entry = this.windows.get(key);

    if (!entry || now >= entry.resetAt) {
      // New window
      this.windows.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }

    if (entry.count >= limit) {
      return false; // rate limited
    }

    entry.count++;
    return true;
  }

  /**
   * Get remaining requests for a key. Returns -1 if no window exists.
   */
  remaining(key: string, limit: number): number {
    const entry = this.windows.get(key);
    if (!entry || Date.now() >= entry.resetAt) return limit;
    return Math.max(0, limit - entry.count);
  }

  /**
   * Get the reset time for a key (ms since epoch). Returns 0 if no window.
   */
  resetAt(key: string): number {
    const entry = this.windows.get(key);
    if (!entry || Date.now() >= entry.resetAt) return 0;
    return entry.resetAt;
  }

  /**
   * Remove expired window entries
   */
  private cleanup(now = Date.now()): void {
    this.lastCleanup = now;
    for (const [key, entry] of this.windows) {
      if (now >= entry.resetAt) {
        this.windows.delete(key);
      }
    }
  }

  /**
   * Stop the cleanup interval (for graceful shutdown)
   */
  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
  }

  /**
   * Get the number of tracked windows (for testing)
   */
  get size(): number {
    return this.windows.size;
  }
}

// ── Rate limit configurations from security doc ──

export const RATE_LIMITS = {
  register: { limit: 100, windowMs: 60 * 60 * 1000 }, // 100/hour per IP (high to support test suites)
  messages: { limit: 120, windowMs: 60 * 1000 }, // 120/min per user
  reply: { limit: 30, windowMs: 60 * 1000 }, // 30/min per user
  webhook: { limit: 60, windowMs: 60 * 1000 }, // 60/min per channel
  channels: { limit: 100, windowMs: 60 * 60 * 1000 }, // 100/hour per user
} as const;
