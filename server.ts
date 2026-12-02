import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { createServer as createViteServer } from 'vite';
import { getEnvConfig } from './server/config/env.ts';
import { apiRateLimiter } from './server/middleware/rateLimit.ts';
import adminRoutes from './server/routes/admin.ts';
import authRoutes from './server/routes/auth.ts';
import publicRoutes from './server/routes/public.ts';
import setupRoutes from './server/routes/setup.ts';
import studentRoutes from './server/routes/student.ts';

async function startServer() {
  const cfg = getEnvConfig();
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

  app.use(express.json({ limit: '1mb' }));
  app.use('/api', apiRateLimiter);

  // Health & API routes
  app.get('/api/health', (_req, res) => {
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

  // Mount Vite dev middleware in development or serve built dist/ in production
  const isProduction = cfg.nodeEnv === 'production';
  const distPath = path.resolve(process.cwd(), 'dist');

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distPath)) {
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(cfg.port, '0.0.0.0', () => {
    console.log(`LASUSTECH CCE Student Portal server listening on http://0.0.0.0:${cfg.port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
