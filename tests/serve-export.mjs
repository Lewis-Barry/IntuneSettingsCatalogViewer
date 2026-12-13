import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const compress = promisify(gzip);
const types = {
  '.html': 'text/html; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.zip': 'application/zip',
};

/** Serve the real static export, including worker requests and browser cache hits. */
export async function serveExport(port = 0) {
  const root = await realpath('out');
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const file = await realpath(join(root, path, path.endsWith('/') ? 'index.html' : ''));
      if (!file.startsWith(root + sep) || !['GET', 'HEAD'].includes(req.method)) {
        res.writeHead(403).end();
        return;
      }
      const type = types[extname(file)] ?? 'application/octet-stream';
      const body = await readFile(file);
      const encoded = /\bgzip\b/.test(req.headers['accept-encoding']) && /\.(html|txt|css|js|json|svg)$/.test(file);
      const bytes = encoded ? await compress(body) : body;
      res.setHeader('Content-Length', bytes.length);
      res.writeHead(200, {
        'Content-Type': type, 'Cache-Control': 'max-age=600',
        'Vary': 'Accept-Encoding', ...(encoded && { 'Content-Encoding': 'gzip' }),
      }).end(bytes);
    } catch (error) {
      if (error.code === 'ENOENT') res.writeHead(404).end();
      else if (error instanceof URIError) res.writeHead(400).end();
      else {
        console.error(error);
        res.writeHead(500).end();
      }
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await serveExport(4173);
