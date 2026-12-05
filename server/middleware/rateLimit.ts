import type { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { getClientIp, getRequestId, logWarn } from '../utils/logger.ts';

function buildRateLimitHandler(limiterName: string, message: string) {
  return (req: Request, res: Response) => {
    const requestId = getRequestId(req);
    logWarn('rate-limit', 'RATE_LIMIT_EXCEEDED', {
      requestId,
      limiter: limiterName,
      method: req.method,
      path: req.originalUrl || req.path,
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || null,
    });
    res.status(429).json({
      error: message,
      requestId,
    });
  };
}

// Strict limiter for authentication, activation, and first-admin bootstrap routes
export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 20,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: buildRateLimitHandler(
    'authRateLimiter',
    'Too many authentication attempts. Please wait 15 minutes and try again.',
  ),
});

// General API limiter to protect backend endpoints
export const apiRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  limit: 120,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: buildRateLimitHandler(
    'apiRateLimiter',
    'Too many requests. Please slow down and try again shortly.',
  ),
});
