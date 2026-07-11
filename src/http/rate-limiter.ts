export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export class RateLimiter {
  readonly #maximum: number;
  readonly #windowMs: number;
  readonly #attempts = new Map<string, number[]>();

  constructor(maximum: number, windowMs: number) {
    this.#maximum = maximum;
    this.#windowMs = windowMs;
  }

  consume(key: string, now = Date.now()): RateLimitResult {
    const cutoff = now - this.#windowMs;
    const attempts = (this.#attempts.get(key) ?? []).filter(
      (timestamp) => timestamp > cutoff,
    );

    if (attempts.length >= this.#maximum) {
      const oldest = attempts[0] ?? now;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + this.#windowMs - now) / 1_000)),
      };
    }

    attempts.push(now);
    this.#attempts.set(key, attempts);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}
