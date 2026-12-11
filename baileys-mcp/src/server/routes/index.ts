import { Router } from 'express';
import { accountsRouter } from './accounts.routes.js';
import { antigravityRouter } from './antigravity.routes.js';
import { subscriptionsRouter } from './subscriptions.routes.js';
import { whatsappRouter } from './whatsapp.routes.js';

export const apiRouter: Router = Router();

// Mount sub-routers
apiRouter.use('/accounts', accountsRouter);
apiRouter.use('/antigravity-links', antigravityRouter);
apiRouter.use('/antigravity', antigravityRouter);
apiRouter.use('/subscriptions', subscriptionsRouter);
apiRouter.use('/', whatsappRouter);

export { sseRouter } from './sse.routes.js';
