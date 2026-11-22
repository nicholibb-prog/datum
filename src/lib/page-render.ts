import { ServerResponse } from "node:http";
import { Duplex } from "node:stream";

export interface RenderedPage {
  bytes: Buffer;
  status: number;
}

export interface RenderInput {
  request: unknown;
  handle: (request: unknown, response: ServerResponse) => Promise<void>;
  host: string;
  port: number;
  timeoutMs?: number;
}

/** A Duplex that swallows writes: the render never reaches a real socket. */
export type SinkSocket = Duplex & { address(): { address: string; family: string; port: number } };

export function sinkSocket(host: string, port: number): SinkSocket {
  const socket = new Duplex({
    read() {},
    write(_chunk, _encoding, callback) {
      callback();
    },
  }) as SinkSocket & Record<string, unknown>;
  socket.remoteAddress = "127.0.0.1";
  socket.remotePort = 0;
  socket.localAddress = host;
  socket.localPort = port;
  socket.setTimeout = () => socket;
  socket.setNoDelay = () => socket;
  socket.setKeepAlive = () => socket;
  socket.cork = () => {};
  socket.uncork = () => {};
  socket.address = () => ({ address: host, family: "IPv4", port });
  return socket;
}

/**
 * Runs Next's request handler for one request and returns the body bytes.
 * Next writes into a real ServerResponse attached to a sink socket, so every
 * header and stream call it makes behaves as in production.
 */
export function renderToBuffer(input: RenderInput): Promise<RenderedPage> {
  const timeoutMs = input.timeoutMs ?? 15_000;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const settle = (fn: (value: RenderedPage) => void, value: RenderedPage, error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else fn(value);
    };
    const timer = setTimeout(() => settle(() => undefined, { bytes: Buffer.alloc(0), status: 0 }, new Error("render timeout")), timeoutMs);
    const socket = sinkSocket(input.host, input.port);
    const response = new ServerResponse(input.request as never);
    response.assignSocket(socket as never);
    const write = response.write.bind(response);
    response.write = (chunk: unknown, encoding?: unknown, callback?: unknown) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return write(chunk as never, encoding as never, callback as never);
    };
    const end = response.end.bind(response);
    response.end = ((chunk?: unknown, encoding?: unknown, callback?: unknown) => {
      if (typeof chunk === "function") return end(chunk as never);
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return end(chunk as never, encoding as never, callback as never);
    }) as typeof response.end;
    const finishPage = () => {
      // Next can end the response before every Suspense boundary flushes; if a
      // boundary is still streaming, wait for it instead of caching a shell.
      if (response.writableEnded) settle(resolve, { bytes: Buffer.concat(chunks), status: response.statusCode });
    };
    response.on("finish", finishPage);
    response.on("error", (error: Error) => settle(() => undefined, { bytes: Buffer.alloc(0), status: 0 }, error));
    input.handle(input.request, response).then(finishPage).catch((error: Error) => settle(() => undefined, { bytes: Buffer.alloc(0), status: 0 }, error));
  });
}
