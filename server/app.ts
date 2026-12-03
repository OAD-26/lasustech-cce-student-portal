import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { apiRateLimiter } from './middleware/rateLimit.ts';
import adminRoutes from './routes/admin.ts';
import authRoutes from './routes/auth.ts';
import publicRoutes from './routes/public.ts';
import setupRoutes from './routes/setup.ts';
import studentRoutes from './routes/student.ts';

export function createApiApp() {
  const app = express();

  app.set('trust proxy', 1);

  app.use(
    helmet({
      frameguard: false,
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: false,
      crossOriginResourcePolicy: false,
    }),
  );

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
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.use('/api/setup', setupRoutes);
  app.use('/api/public', publicRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/student', studentRoutes);

  // Ensure unknown /api routes return JSON instead of falling through to SPA HTML
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Ensure unexpected Express errors on /api return JSON instead of HTML
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      console.error('[express/api] error:', err instanceof Error ? err.message : err);
      res.status(500).json({ error: 'An unexpected server error occurred.' });
      return;
    }
    next(err);
  });

  return app;
}
