/**
 * Profile A: typed RPC session/server helpers.
 * Transport-agnostic: the actual Electrobun `MainView`/`RPCSchema` binding is
 * injected, so this module compiles and tests without native binaries.
 */

export type RpcMethod = (...args: unknown[]) => unknown | Promise<unknown>;

export interface RpcHandlers {
  [method: string]: RpcMethod;
}

export interface RpcSchema {
  requests: Record<string, { params: unknown; response: unknown }>;
  messages: Record<string, unknown>;
}

export type RpcRequestSchema = RpcSchema["requests"];
export type RpcMessageSchema = RpcSchema["messages"];

/** Structural view of an Electrobun message transport. */
export interface RpcTransport {
  send(topic: string, payload: unknown): void;
  on(topic: string, listener: (payload: unknown) => void): () => void;
}

export interface RpcSessionOptions {
  transport: RpcTransport;
  /** Topic used for the request channel. */
  requestTopic?: string;
  /** Topic used for server-pushed messages. */
  messageTopic?: string;
  /** Optional auth token getter; token is never logged. */
  getAuthToken?: () => Promise<string | null>;
}

/**
 * A typed RPC session wrapping a structural transport. Request/response
 * correlation is handled by the injected transport; this class owns handler
 * dispatch and error normalization.
 */
export class RpcSession {
  private readonly transport: RpcTransport;
  private readonly requestTopic: string;
  private readonly messageTopic: string;
  private readonly getAuthToken?: () => Promise<string | null>;
  private readonly handlers = new Map<string, RpcMethod>();
  private unsubscribe: (() => void) | null = null;

  constructor(options: RpcSessionOptions) {
    this.transport = options.transport;
    this.requestTopic = options.requestTopic ?? "rpc:request";
    this.messageTopic = options.messageTopic ?? "rpc:message";
    this.getAuthToken = options.getAuthToken;
  }

  /** Register a request handler, replacing any existing one for the method. */
  register(method: string, handler: RpcMethod): void {
    this.handlers.set(method, handler);
  }

  /** Begin listening for incoming requests on the transport. */
  listen(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.transport.on(this.requestTopic, (payload) => {
      void this.dispatch(payload);
    });
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private async dispatch(payload: unknown): Promise<void> {
    const msg = payload as { id?: string; method?: string; params?: unknown };
    if (!msg || typeof msg.method !== "string" || typeof msg.id !== "string") return;
    const handler = this.handlers.get(msg.method);
    if (!handler) {
      this.transport.send(this.requestTopic, { id: msg.id, error: "unknown method" });
      return;
    }
    try {
      if (this.getAuthToken) await this.getAuthToken();
      const result = await handler(msg.params);
      this.transport.send(this.requestTopic, { id: msg.id, result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.transport.send(this.requestTopic, { id: msg.id, error: message });
    }
  }

  /** Send a server-pushed message on the message topic. */
  push(message: unknown): void {
    this.transport.send(this.messageTopic, message);
  }

  /** Subscribe to server-pushed messages. */
  onPush(listener: (message: unknown) => void): () => void {
    return this.transport.on(this.messageTopic, listener);
  }
}

/** Define a typed RPC handler table keyed by method name. */
export function defineRpcHandlers<T extends RpcHandlers>(handlers: T): T {
  return handlers;
}

/** Build an in-memory transport pair for tests and preview harnesses. */
export function createInMemoryRpcPair(): {
  client: RpcTransport;
  server: RpcTransport;
} {
  type Listener = (payload: unknown) => void;
  const topics = new Map<string, Set<Listener>>();

  function make(side: "client" | "server", otherSide: "server" | "client"): RpcTransport {
    return {
      send(topic: string, payload: unknown): void {
        const key = `${otherSide}:${topic}`;
        for (const listener of topics.get(key) ?? []) listener(payload);
      },
      on(topic: string, listener: Listener): () => void {
        const key = `${side}:${topic}`;
        let set = topics.get(key);
        if (!set) {
          set = new Set();
          topics.set(key, set);
        }
        set.add(listener);
        return () => set!.delete(listener);
      },
    };
  }

  return { client: make("client", "server"), server: make("server", "client") };
}
