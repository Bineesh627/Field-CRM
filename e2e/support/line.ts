/**
 * The connection between one phone and the server. The browser's own "offline" switch does not
 * reach a service worker that wakes by itself, so the line is really cut here.
 */
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { BrowserContext } from '@playwright/test';
import { WEB_PORT } from './env.js';

export class Line {
  /** Lets the server act on every write, and loses its first answer. */
  losesAnswers = false;
  readonly lost = new Set<string>();
  private connected = true;
  private readonly sockets = new Set<Socket>();
  private readonly server: Server;

  constructor() {
    this.server = createServer((incoming, outgoing) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
      incoming.on('end', () => {
        const body = Buffer.concat(chunks);
        const { method = 'GET', url = '/', headers } = incoming;
        const id = `${method} ${url} ${String(headers['idempotency-key'] ?? '')}`;
        const lose = this.losesAnswers && method !== 'GET' && /^\/api\/v1\/(jobs|attachments)\//.test(url) && !this.lost.has(id);
        const upstream = request({ host: 'localhost', port: WEB_PORT, method, path: url, headers }, (answer) => {
          if (lose) {
            answer.resume();
            answer.on('end', () => {
              this.lost.add(id);
              incoming.socket.destroy();
            });
            return;
          }
          outgoing.writeHead(answer.statusCode!, answer.headers);
          answer.pipe(outgoing);
        });
        upstream.on('error', () => incoming.socket.destroy());
        upstream.end(body);
      });
    });
    this.server.on('connection', (socket) => {
      if (!this.connected) return void socket.destroy();
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
      socket.on('error', () => undefined);
    });
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return this;
  }

  /** Sends the browser's traffic for the workspaces through this line. */
  get browserArgument(): string {
    return `--host-resolver-rules=MAP *.localhost:${WEB_PORT} 127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async cut(context?: BrowserContext): Promise<void> {
    this.connected = false;
    this.sockets.forEach((socket) => socket.destroy());
    await context?.setOffline(true);
  }

  async restore(context: BrowserContext): Promise<void> {
    this.connected = true;
    await context.setOffline(false);
  }

  async stop(): Promise<void> {
    this.sockets.forEach((socket) => socket.destroy());
    await new Promise((resolve) => this.server.close(resolve));
  }
}
