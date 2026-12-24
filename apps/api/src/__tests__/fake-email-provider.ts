import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ProviderReply {
  status: number;
  name?: string;
  headers?: Record<string, string>;
}

/** Local stand-in for Resend. `null` accepts the request and never answers. */
export async function startFakeEmailProvider() {
  const requests: Array<{
    headers: IncomingHttpHeaders;
    body: { from: string; to: string[]; subject: string; text: string };
  }> = [];
  const replies: Array<ProviderReply | null> = [];
  const server = createServer((request, response) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => (raw += chunk));
    request.on('end', () => {
      const body = JSON.parse(raw) as (typeof requests)[number]['body'];
      requests.push({ headers: request.headers, body });
      const reply = replies.length > 0 ? replies.shift() : { status: 200 };
      if (!reply) return;
      response.writeHead(reply.status, {
        'content-type': 'application/json',
        ...reply.headers,
      });
      // Like the real provider, an error message may quote the address.
      response.end(
        JSON.stringify(
          reply.name
            ? { name: reply.name, message: `Refused for ${body.to[0]}` }
            : { id: 'synthetic' },
        ),
      );
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}/emails`,
    requests,
    replies,
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}
