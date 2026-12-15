import express from 'express';
import http from 'http';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import apiRouter from './server/api.ts';
import { initFirestoreDb, probeFirestoreRules } from './server/db.ts';

async function startServer() {
  // Run Firestore boot check & rules probe concurrently so port 3000 binds immediately
  // and passes dev server startup checks without waiting on network round-trips.
  const dbInitPromise = initFirestoreDb()
    .then(() => {
      probeFirestoreRules().catch((err) => {
        console.error('[Firestore] Rules probe error:', err?.message || err);
      });
    })
    .catch((err) => {
      console.error('[Firestore] Boot init error:', err?.message || err);
    });

  const app = express();

  // Dev server must always bind to port 3000 (or CLI --port).
  // Avoid using process.env.PORT in development as it is set to 8080 by container/nginx.
  let PORT = 3000;
  const portArgIdx = process.argv.indexOf('--port');
  const portEqArg = process.argv.find((a) => a.startsWith('--port='));
  if (portArgIdx !== -1 && process.argv[portArgIdx + 1]) {
    PORT = parseInt(process.argv[portArgIdx + 1], 10);
  } else if (portEqArg) {
    PORT = parseInt(portEqArg.split('=')[1], 10);
  } else if (process.env.NODE_ENV === 'production' && process.env.PORT) {
    PORT = parseInt(process.env.PORT, 10);
  }

  const httpServer = http.createServer(app);

  // Parse JSON payloads
  app.use(express.json());

  // Health check responds immediately once HTTP server is listening
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Ensure initial Firestore check/seeding finishes before handling API requests
  app.use('/api', async (_req, _res, next) => {
    await dbInitPromise;
    next();
  });

  // Mount backend API routes
  app.use('/api', apiRouter);

  const isProduction = process.env.NODE_ENV === 'production';

  if (isProduction) {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  } else {
    const vitePromise = createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Game Lounge System running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

