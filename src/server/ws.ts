import type { Server } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { verifySupabaseAccessToken } from '../../api/_lib/http.js';
import { getOrCreateUser, getOwnedCompany } from './dbHelpers.ts';

interface ClientMeta {
  ws: WebSocket;
  companyId: number | null;
  userId: number | null;
}

const clients = new Set<ClientMeta>();

export function setupWebSocketServer(httpServer: Server): void {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

  wss.on('connection', (ws) => {
    const meta: ClientMeta = { ws, companyId: null, userId: null };
    clients.add(meta);

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as {
          type?: string;
          token?: string;
          companyId?: number;
        };

        if (msg.type === 'subscribe' && typeof msg.token === 'string') {
          const decoded = await verifySupabaseAccessToken(msg.token);
          const user = await getOrCreateUser(
            decoded.uid,
            decoded.email ?? '',
            typeof decoded.name === 'string' ? decoded.name : undefined,
          );
          meta.userId = user.id;

          if (typeof msg.companyId === 'number' && Number.isInteger(msg.companyId)) {
            const owned = await getOwnedCompany(msg.companyId, user.id);
            if (owned) {
              meta.companyId = owned.id;
              ws.send(JSON.stringify({ type: 'subscribed', companyId: owned.id }));
            } else {
              ws.send(JSON.stringify({ type: 'error', message: 'Access denied to company room' }));
            }
          } else {
            meta.companyId = null;
            ws.send(JSON.stringify({ type: 'authenticated', userId: user.id }));
          }
        } else if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }));
        }
      } catch {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'error', message: 'Subscription rejected' }));
        }
      }
    });

    ws.on('close', () => {
      clients.delete(meta);
    });
  });
}

export function broadcastCompanyEvent(
  companyId: number,
  event: string,
  payload: Record<string, unknown>,
): void {
  const message = JSON.stringify({
    type: 'event',
    event,
    companyId,
    payload,
    timestamp: new Date().toISOString(),
  });

  for (const client of clients) {
    if (client.companyId === companyId && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(message);
    }
  }
}
