// WebSocket transport facade.
// Delegates real-time delivery and connection counts to the active RelayContext
// (Cloudflare Durable Objects WebSocket Hibernation API).

import { logger } from "./logger.ts";
import { getRelayContext } from "./runtime.ts";

/**
 * Push a JSON message to a user's active WebSocket connections.
 */
export function pushToUser(userId: string, message: unknown): void {
  const ctx = getRelayContext();
  if (ctx) {
    ctx.ws.pushToUser(userId, message);
    return;
  }
  logger.debug(
    "ws",
    "No active RelayContext — skipping WebSocket push",
    { userId },
  );
}

/**
 * Get the number of active WebSocket connections (optionally scoped to one user).
 */
export function getConnectionCount(userId?: string): number {
  const ctx = getRelayContext();
  return ctx ? ctx.ws.getConnectionCount(userId) : 0;
}
