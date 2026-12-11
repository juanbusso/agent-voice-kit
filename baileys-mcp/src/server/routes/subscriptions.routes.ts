import { Router, type Request, type Response } from 'express';
import { db } from '../../db/database.js';

export const subscriptionsRouter: Router = Router();

// List all subscriptions (or filter by chatJid)
subscriptionsRouter.get('/', (req: Request, res: Response) => {
  const chatJid = (req.query.chatJid as string) || undefined;
  const subscriptions = db.getSubscriptions(chatJid);
  res.json({ count: subscriptions.length, subscriptions });
});

// Create or update subscription
subscriptionsRouter.post('/', (req: Request, res: Response) => {
  const { chatJid, chatName, conversationId, senderAccount, isActive } = req.body;

  if (!chatJid || !conversationId) {
    res.status(400).json({ error: 'Missing chatJid or conversationId in body' });
    return;
  }

  try {
    const result = db.saveSubscription({
      chatJid,
      chatName,
      conversationId,
      senderAccount,
      isActive: isActive !== false,
    });
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Toggle subscription active status
subscriptionsRouter.post('/:id/toggle', (req: Request, res: Response) => {
  const id = Number(req.params.id);
  const { isActive } = req.body;

  if (isNaN(id)) {
    res.status(400).json({ error: 'Invalid subscription id' });
    return;
  }

  try {
    db.toggleSubscription(id, Boolean(isActive));
    res.json({ success: true, id, isActive: Boolean(isActive) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// Delete subscription by ID
subscriptionsRouter.delete('/:id', (req: Request, res: Response) => {
  const id = Number(req.params.id);

  if (isNaN(id)) {
    res.status(400).json({ error: 'Invalid subscription id' });
    return;
  }

  try {
    db.deleteSubscriptionById(id);
    res.json({ success: true, id });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});
