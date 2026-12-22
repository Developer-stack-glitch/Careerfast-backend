// Lightweight in-memory rate limiter middleware for API, authentication, and OTP endpoints
const rateLimitBuckets = new Map();
const MAX_BUCKETS = 50000;

// Periodic cleanup every 5 minutes to prevent memory leaks
setInterval(() => {
  const now = Date.now();
  for (const [key, data] of rateLimitBuckets.entries()) {
    if (now > data.resetTime) {
      rateLimitBuckets.delete(key);
    }
  }
}, 5 * 60 * 1000).unref?.();

const getClientIp = (req) => {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || "unknown-ip";
};

const createRateLimiter = ({ windowMs, maxRequests, message, keyScope }) => {
  return (req, res, next) => {
    const clientIp = getClientIp(req);
    const scope = keyScope || `${req.baseUrl || ""}${req.path || ""}`;
    const bucketKey = `${scope}:${clientIp}`;
    const now = Date.now();

    let bucket = rateLimitBuckets.get(bucketKey);

    if (!bucket || now > bucket.resetTime) {
      if (rateLimitBuckets.size >= MAX_BUCKETS) {
        // Evict expired entries first; if still full, drop oldest key
        for (const [k, v] of rateLimitBuckets.entries()) {
          if (now > v.resetTime) rateLimitBuckets.delete(k);
        }
        if (rateLimitBuckets.size >= MAX_BUCKETS) {
          const firstKey = rateLimitBuckets.keys().next().value;
          if (firstKey !== undefined) rateLimitBuckets.delete(firstKey);
        }
      }
      bucket = {
        count: 1,
        resetTime: now + windowMs,
      };
      rateLimitBuckets.set(bucketKey, bucket);
      return next();
    }

    bucket.count += 1;

    if (bucket.count > maxRequests) {
      const retryAfterSec = Math.ceil((bucket.resetTime - now) / 1000);
      res.set("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        success: false,
        message: message || "Too many requests. Please slow down and try again later.",
        retryAfter: retryAfterSec,
      });
    }

    next();
  };
};

// 15 login / registration / password-reset attempts per minute per IP
const authLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 15,
  message: "Too many login attempts. Please wait a minute before trying again.",
});

// 6 OTP requests/verifications per 3 minutes per IP
const otpLimiter = createRateLimiter({
  windowMs: 3 * 60 * 1000,
  maxRequests: 6,
  message: "Too many OTP requests. Please wait a few minutes before trying again.",
});

// 20 public form submissions per 10 minutes per IP
const publicFormLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 20,
  message: "Too many submissions. Please wait a few minutes before trying again.",
});

// General API safety net: 400 requests per minute per IP
const apiLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 400,
  keyScope: "global-api",
  message: "Too many requests. Please slow down and try again shortly.",
});

module.exports = {
  createRateLimiter,
  authLimiter,
  otpLimiter,
  publicFormLimiter,
  apiLimiter,
};
