import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();

// Railway injects PORT. Binding 0.0.0.0 is required or health checks never resolve.
const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';

app.get('/health', (_req, res) => res.status(200).send('OK'));

app.use(
  express.static(join(__dirname, 'dist'), {
    maxAge: '1y',
    setHeaders(res, path) {
      if (path.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  })
);

app.get('*', (_req, res) => res.sendFile(join(__dirname, 'dist', 'index.html')));

app.listen(PORT, HOST, () => {
  console.log(`freqysynth listening on ${HOST}:${PORT}`);
});
