// @ts-check
import { createServer } from 'node:http'
import { AnswerLost } from './provider.js'

/** Puts a Request → Response function behind a port. @param {(req: Request) => Promise<Response>} handle @param {number} [port] @returns {Promise<{ url: string, close(): void }>} */
export function serve(handle, port = 0) {
  const server = createServer(async (req, res) => {
    try {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const headers = /** @type {Record<string, string>} */ (Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === 'string')))
      const out = await handle(new Request(`http://localhost${req.url}`, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined }))
      res.writeHead(out.status, Object.fromEntries(out.headers)).end(Buffer.from(await out.arrayBuffer()))
    } catch (e) {
      if (e instanceof AnswerLost) return void req.socket.destroy()
      res.writeHead(500).end()
    }
  })
  return new Promise((done, fail) => server.once('error', fail).listen(port, '127.0.0.1', () => {
    const a = /** @type {import('node:net').AddressInfo} */ (server.address())
    done({ url: `http://127.0.0.1:${a.port}`, close: () => { server.close(); server.closeAllConnections() } })
  }))
}
