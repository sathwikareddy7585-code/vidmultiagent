import type { Request, Response, NextFunction } from 'express';
import { HttpError, verifySupabaseAccessToken, type VerifiedUser } from '../../api/_lib/http.js';

export interface AuthRequest extends Request {
  user?: VerifiedUser;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication token missing' });
    return;
  }

  try {
    req.user = await verifySupabaseAccessToken(token);
    next();
  } catch (error) {
    if (error instanceof HttpError) {
      res.status(error.statusCode).json({ error: error.message, code: error.code });
      return;
    }
    res.status(401).json({ error: 'Invalid or expired authentication session' });
  }
};
