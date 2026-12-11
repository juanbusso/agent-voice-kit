import type { Request } from 'express';

/**
 * Extracts session/account ID from query, body, or headers with 'default' fallback
 */
export function getAccountId(req: Request): string {
  return (
    (req.query.account as string) ||
    (req.body?.account as string) ||
    (req.headers['x-account-id'] as string) ||
    'default'
  );
}
