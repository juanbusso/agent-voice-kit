import { Router, type Request, type Response } from 'express';
import { db } from '../../db/database.js';
import { sessionManager } from '../../baileys/sessionManager.js';

export const accountsRouter: Router = Router();

// List all accounts with real-time status
accountsRouter.get('/', (_req: Request, res: Response) => {
  const dbAccounts = db.getAccounts();
  const result = dbAccounts.map((acc) => {
    const client = sessionManager.getSession(acc.id);
    const status = client ? client.getStatus() : undefined;
    return {
      ...acc,
      status: status?.status || 'disconnected',
      qrCodeDataUrl: status?.qrCodeDataUrl,
      user: status?.user,
      lastDisconnectReason: status?.lastDisconnectReason,
    };
  });
  res.json({ count: result.length, accounts: result });
});

// Create a new account session
accountsRouter.post('/', async (req: Request, res: Response) => {
  const { id, name } = req.body;
  if (!id || typeof id !== 'string') {
    res.status(400).json({ error: 'Missing or invalid "id" property' });
    return;
  }
  try {
    const client = await sessionManager.createSession(id, name);
    res.json({
      success: true,
      sessionId: client.sessionId,
      name: client.sessionName,
      status: client.getStatus(),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Delete an account session
accountsRouter.delete('/:id', async (req: Request, res: Response) => {
  const id = String(req.params.id);
  try {
    await sessionManager.deleteSession(id);
    res.json({ success: true, message: `Account "${id}" successfully deleted` });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Restart an account session
accountsRouter.post('/:id/restart', async (req: Request, res: Response) => {
  const id = String(req.params.id);
  try {
    await sessionManager.restartSession(id);
    res.json({ success: true, message: `Account "${id}" restarting...` });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Relink an account (logout + clear session + start to generate fresh QR)
accountsRouter.post('/:id/relink', async (req: Request, res: Response) => {
  const id = String(req.params.id);
  try {
    const client = sessionManager.getSession(id);
    await client.logout();
    await client.start();
    res.json({ success: true, message: `Account "${id}" reset. New QR code generating...` });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Serve raw QR image
accountsRouter.get('/:id/qr.png', (req: Request, res: Response) => {
  const id = String(req.params.id);
  const client = sessionManager.getSession(id);
  const status = client?.getStatus();
  if (!status?.qrCodeDataUrl) {
    res.status(404).send('QR code not ready or account already connected');
    return;
  }
  const base64Data = status.qrCodeDataUrl.replace(/^data:image\/png;base64,/, '');
  const img = Buffer.from(base64Data, 'base64');
  res.writeHead(200, {
    'Content-Type': 'image/png',
    'Content-Length': img.length,
  });
  res.end(img);
});
