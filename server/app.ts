import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { getEnvConfig } from './config/env.ts';
import { apiRateLimiter } from './middleware/rateLimit.ts';
import adminRoutes from './routes/admin.ts';
import authRoutes from './routes/auth.ts';
import publicRoutes from './routes/public.ts';
import setupRoutes from './routes/setup.ts';
import studentRoutes from './routes/student.ts';
import {
  getClientIp,
  getRequestId,
  logError,
  logInfo,
  logWarn,
} from './utils/logger.ts';

export function createApiApp() {
  const app = express();

  app.set('trust proxy', 1);

  const envCfg = getEnvConfig();
  if (!envCfg.codePepperConfigured) {
    logWarn('env-config', 'EPHEMERAL_PEPPER_ACTIVE', {
      message:
        'CODE_PEPPER is not set in environment variables; using an ephemeral per-instance secret. Set CODE_PEPPER in Vercel/Node environment variables for persistent activation code hashing.',
    });
  }

  app.use(
    helmet({
      frameguard: false,
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: false,
    }),
  );

  // Attach unique requestId and structured API access/error logging
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const requestId = getRequestId(req);
    const startMs = Date.now();
    res.setHeader('X-Request-Id', requestId);

    res.on('finish', () => {
      const durationMs = Date.now() - startMs;
      const context = {
        requestId,
        method: req.method,
        path: req.originalUrl || req.path,
        statusCode: res.statusCode,
        durationMs,
        ip: getClientIp(req),
      };

      if (res.statusCode >= 500) {
        logWarn('http-api', 'API_RESPONSE_5XX', context);
      } else if (res.statusCode >= 400) {
        logWarn('http-api', 'API_RESPONSE_4XX', context);
      } else {
        logInfo('http-api', 'API_RESPONSE_OK', context);
      }
    });

    next();
  });

  // If a serverless platform (e.g. Vercel) already pre-parsed req.body before Express runs,
  // mark _body = true so express.json() does not attempt to re-read an already-drained stream.
  app.use((req: Request, _res: Response, next: NextFunction) => {
    const reqWithBody = req as Request & { _body?: boolean };
    if (
      reqWithBody.body !== undefined &&
      reqWithBody.body !== null &&
      typeof reqWithBody.body === 'object'
    ) {
      reqWithBody._body = true;
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use('/api', apiRateLimiter);

  // Health & API routes
  app.get('/api/health', (req: Request, res: Response) => {
    res.json({ ok: true, requestId: getRequestId(req) });
  });

  app.use('/api/setup', setupRoutes);
  app.use('/api/public', publicRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/student', studentRoutes);

  // Ensure unknown /api routes return JSON instead of falling through to SPA HTML
  app.use('/api', (req: Request, res: Response) => {
    const requestId = getRequestId(req);
    logWarn('http-api', 'API_ENDPOINT_NOT_FOUND', {
      requestId,
      method: req.method,
      path: req.originalUrl || req.path,
      ip: getClientIp(req),
    });
    res.status(404).json({
      error: `API endpoint not found: ${req.method} ${req.originalUrl || req.path}`,
      requestId,
    });
  });

  // Ensure unexpected Express errors on /api return JSON instead of HTML
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      const requestId = getRequestId(req);
      const errObj = err as { status?: number; statusCode?: number; type?: string } | null;
      const isMalformedJson =
        err instanceof SyntaxError &&
        (errObj?.status === 400 || errObj?.statusCode === 400 || errObj?.type === 'entity.parse.failed');

      if (isMalformedJson) {
        logWarn('http-api', 'INVALID_JSON_PAYLOAD', {
          requestId,
          method: req.method,
          path: req.originalUrl || req.path,
          ip: getClientIp(req),
          message: err.message,
        });
        res.status(400).json({
          error: 'Malformed JSON request payload.',
          requestId,
        });
        return;
      }

      logError('http-api', 'UNHANDLED_EXPRESS_ERROR', err, {
        requestId,
        method: req.method,
        path: req.originalUrl || req.path,
        ip: getClientIp(req),
      });
      res.status(500).json({
        error: 'An unexpected server error occurred.',
        requestId,
      });
      return;
    }
    next(err);
  });

  return app;
}
