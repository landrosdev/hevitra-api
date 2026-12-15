export interface RateLimitPolicy {
  action: string;
  limit: number;
  windowMs: number;
  message: string;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}
