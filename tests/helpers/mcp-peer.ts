/**
 * The client end of an in-process MCP connection.
 *
 * Requests travel through the protocol layer of the SDK, so a test sees the
 * schemas, the validation and the result shape a real client sees, and reads
 * none of the SDK's private state.
 */
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";

interface Reply {
  id?: string | number;
  result?: unknown;
  error?: { code: number; message: string };
}

interface Waiter {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

export interface McpPeer {
  /** Send one request and answer its result, or reject with the server's error. */
  request<T>(method: string, params?: Record<string, unknown>): Promise<T>;
  callTool<T>(name: string, args: Record<string, unknown>): Promise<T>;
}

/** A server holds one connection, so every caller of the same server shares it. */
const peers = new WeakMap<McpServer, McpPeer>();

export function connectPeer(server: McpServer): McpPeer {
  const open = peers.get(server) ?? openPeer(server);
  peers.set(server, open);
  return open;
}

/** Connect to `server`. The handshake runs before the first request goes out. */
function openPeer(server: McpServer): McpPeer {
  const [near, far] = InMemoryTransport.createLinkedPair();
  const waiters = new Map<number, Waiter>();
  let nextId = 1;

  near.onmessage = (message) => {
    const reply = message as Reply;
    const waiter = waiters.get(Number(reply.id));
    if (!waiter) return;
    waiters.delete(Number(reply.id));
    if (reply.error) waiter.reject(new Error(reply.error.message));
    else waiter.resolve(reply.result);
  };

  const send = (method: string, params: Record<string, unknown>): Promise<unknown> => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      waiters.set(id, { resolve, reject });
      near.send({ jsonrpc: "2.0", id, method, params }).catch(reject);
    });
  };

  const ready = (async () => {
    await server.connect(far);
    await near.start();
    await send("initialize", {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "test-peer", version: "0.0.0" },
    });
    await near.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  })();
  // A handshake that failed is reported by the request that waited on it.
  ready.catch(() => {});

  const request = async <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    await ready;
    return (await send(method, params)) as T;
  };

  return {
    request,
    callTool: (name, args) => request("tools/call", { name, arguments: args }),
  };
}
