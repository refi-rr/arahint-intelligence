import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';

/**
 * Lightweight standalone Frontend host server (non-Docker separated mode).
 * Serves compiled `dist/` on port 8120 and proxies `/api/*` and `/metrics` to the Backend process.
 */
const frontendPort = Number(process.env.FRONTEND_PORT || 8120);
const backendUrl = new URL(process.env.BACKEND_URL || 'http://127.0.0.1:3000');
const distDir = path.resolve(process.cwd(), 'dist');

const app = express();
app.disable('x-powered-by');

function proxyToBackend(req: express.Request, res: express.Response) {
  const options: http.RequestOptions = {
    hostname: backendUrl.hostname,
    port: backendUrl.port || 3000,
    path: req.originalUrl,
    method: req.method,
    headers: { ...req.headers, host: backendUrl.host },
  };

  const proxyReq = http.request(options, (proxyRes) => {
    res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
    proxyRes.pipe(res, { end: true });
  });

  proxyReq.on('error', (err) => {
    if (!res.headersSent) {
      res.status(502).json({ error: `Backend unreachable: ${err.message}` });
    }
  });

  req.pipe(proxyReq, { end: true });
}

app.use('/api', proxyToBackend);
app.get('/metrics', proxyToBackend);

app.use(express.static(distDir));
app.get('*', (_req, res) => {
  const indexFile = path.join(distDir, 'index.html');
  if (fs.existsSync(indexFile)) {
    res.sendFile(indexFile);
  } else {
    res.status(404).send('Frontend build not found. Run npm run build first.');
  }
});

app.listen(frontendPort, '0.0.0.0', () => {
  console.log(
    `Arahint Intelligence Frontend listening on http://0.0.0.0:${frontendPort} -> Backend ${backendUrl.origin}`
  );
});
