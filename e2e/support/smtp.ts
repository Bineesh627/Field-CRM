/** Just enough SMTP to receive what the worker sends, and keep each message as a file. */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import path from 'node:path';

export function startMailSink(port: number, directory: string): Promise<Server> {
  const server = createServer((socket) => {
    let buffer = '';
    let data: string[] | null = null;
    socket.setEncoding('utf8');
    socket.on('error', () => socket.destroy());
    socket.write('220 sink\r\n');
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data) {
          if (line === '.') {
            writeFileSync(path.join(directory, `${Date.now()}-${randomUUID()}.eml`), data.join('\r\n'));
            data = null;
            socket.write('250 stored\r\n');
          } else data.push(line.startsWith('..') ? line.slice(1) : line);
        } else if (/^DATA/i.test(line)) {
          data = [];
          socket.write('354 go on\r\n');
        } else if (/^QUIT/i.test(line)) {
          socket.end('221 bye\r\n');
        } else {
          socket.write('250 ok\r\n');
        }
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
