// WebSocket client for the Adena relay (adena-push-service docs/relay.md): JSON-RPC over `GET /v1/relay?clientId=`.

export interface RelayInboundMessage {
  topic: string;
  messageId: string;
  // Base64 envelope; only the two peers hold the key.
  message: string;
}

export class RelayError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RelayError';
  }
}

export interface RelaySocket {
  readonly readyState: number;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  send(data: string): void;
  close(): void;
}

interface Pending {
  resolve: (result: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const OPEN = 1;
const RPC_TIMEOUT_MS = 10_000;
const MIN_RETRY_MS = 1_000;
const MAX_RETRY_MS = 30_000;

export class RelayClient {
  private socket: RelaySocket | null = null;
  private topics = new Set<string>();
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<(message: RelayInboundMessage) => void>();
  private openWaiters: { resolve: () => void; reject: (error: Error) => void }[] = [];
  private nextId = 1;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(
    private readonly url: string,
    private readonly clientId: string,
    private readonly createSocket: (url: string) => RelaySocket = url => new WebSocket(url) as unknown as RelaySocket,
  ) {}

  // Desired subscriptions; kept across reconnects. The relay resends every unacked message on each subscribe.
  setTopics(topics: readonly string[]): void {
    const next = new Set(topics);

    if (this.isOpen()) {
      [...this.topics].filter(topic => !next.has(topic)).forEach(topic => this.request('unsubscribe', { topic }).catch(() => undefined));
      [...next].filter(topic => !this.topics.has(topic)).forEach(topic => this.request('subscribe', { topic }).catch(() => undefined));
    }

    this.topics = next;

    if (next.size > 0) {
      this.connect();
    } else {
      this.disconnectIfIdle();
    }
  }

  onMessage(listener: (message: RelayInboundMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async publish(topic: string, message: string, ttl: number, prompt = false): Promise<string> {
    try {
      const result = await this.call('publish', { topic, message, ttl, prompt });
      return String(result.messageId);
    } finally {
      this.disconnectIfIdle();
    }
  }

  // Deletes a received message from the relay; sent only after it was handled.
  ack(topic: string, messageId: string): void {
    this.call('ack', { topic, messageId })
      .catch(() => undefined)
      .finally(() => this.disconnectIfIdle());
  }

  close(): void {
    this.closed = true;
    this.clearRetry();
    this.socket?.close();
    this.socket = null;

    const error = new RelayError('disconnected', 'The relay client was closed');

    this.failAll(error);
    this.openWaiters.splice(0).forEach(waiter => waiter.reject(error));
  }

  // Nothing to listen to and nothing in flight: the socket is closed until the next subscribe or publish.
  private disconnectIfIdle(): void {
    if (this.topics.size > 0 || this.pending.size > 0 || this.openWaiters.length > 0) {
      return;
    }

    this.clearRetry();
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  private isOpen(): boolean {
    return this.socket?.readyState === OPEN;
  }

  private async call(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    await this.whenOpen();
    return this.request(method, params);
  }

  private request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const socket = this.socket;

    if (!socket || socket.readyState !== OPEN) {
      return Promise.reject(new RelayError('disconnected', 'The relay is not connected'));
    }

    const id = this.nextId++;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RelayError('timeout', `The relay did not answer ${method}`));
      }, RPC_TIMEOUT_MS);

      this.pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  private whenOpen(): Promise<void> {
    if (this.isOpen()) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      const timer = setTimeout(() => {
        this.openWaiters = this.openWaiters.filter(item => item !== waiter);
        reject(new RelayError('disconnected', `Could not reach the relay at ${this.url}`));
      }, RPC_TIMEOUT_MS);

      waiter.resolve = () => (clearTimeout(timer), resolve());
      waiter.reject = error => (clearTimeout(timer), reject(error));
      this.openWaiters.push(waiter);
      this.connect();
    });
  }

  private connect(): void {
    if (this.closed || this.socket || this.retryTimer) {
      return;
    }

    const socket = this.createSocket(`${this.url.replace(/\/+$/, '')}/v1/relay?clientId=${this.clientId}`);

    this.socket = socket;
    socket.onopen = () => {
      this.attempt = 0;
      this.topics.forEach(topic => this.request('subscribe', { topic }).catch(() => undefined));
      this.openWaiters.splice(0).forEach(waiter => waiter.resolve());
    };
    socket.onmessage = event => this.receive(event.data);
    socket.onerror = () => socket.close();
    socket.onclose = () => {
      if (this.socket !== socket) {
        return;
      }

      const error = new RelayError('disconnected', `The relay connection to ${this.url} closed`);

      this.socket = null;
      this.failAll(error);

      // Reconnects while there is something to listen to; a publish otherwise reconnects on demand.
      if (!this.closed && this.topics.size > 0) {
        const delay = Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** this.attempt++);
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          this.connect();
        }, delay);
      } else {
        this.openWaiters.splice(0).forEach(waiter => waiter.reject(error));
      }
    };
  }

  private receive(data: unknown): void {
    let frame: { id?: number; result?: Record<string, unknown>; error?: { code: string; message: string }; method?: string; params?: RelayInboundMessage };

    try {
      frame = JSON.parse(String(data));
    } catch {
      return;
    }

    if (typeof frame.id === 'number') {
      const pending = this.pending.get(frame.id);

      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(frame.id);
        if (frame.error) {
          pending.reject(new RelayError(frame.error.code, frame.error.message));
        } else {
          pending.resolve(frame.result ?? {});
        }
      }
      return;
    }

    const params = frame.params;

    if (frame.method === 'message' && params && typeof params.topic === 'string' && typeof params.messageId === 'string' && typeof params.message === 'string') {
      this.listeners.forEach(listener => listener({ topic: params.topic, messageId: params.messageId, message: params.message }));
    }
  }

  private failAll(error: Error): void {
    this.pending.forEach(pending => (clearTimeout(pending.timer), pending.reject(error)));
    this.pending.clear();
  }

  private clearRetry(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }
}
