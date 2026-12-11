import express, { type Request, type Response } from 'express';
import cors from 'cors';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiRouter, sseRouter } from './routes/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.resolve(__dirname, '../../public');

export function createWebServer(): express.Express {
  const app: express.Express = express();

  app.use(cors());

  // MCP SSE ANTES de los parsers de body. El transporte SSE lee el stream crudo del POST /message,
  // y express.json() ya lo habría consumido: el cliente MCP recibe "stream is not readable" y se
  // queda sin poder llamar ninguna herramienta.
  app.use(sseRouter);

  // Middleware
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  // Static UI assets (HTML, JS, CSS)
  app.use(express.static(publicDir));

  // REST API Routes (/api/...)
  app.use('/api', apiRouter);

  // Fallback to static index.html
  app.get('/', (_req: Request, res: Response) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  return app;
}
