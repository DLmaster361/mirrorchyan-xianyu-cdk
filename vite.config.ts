import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { handleGateway } from './src/edge/gateway.ts'

export default defineConfig({
  plugins: [vue(), {
    name: 'mirror-gateway',
    configureServer(server) {
      server.middlewares.use('/bridge', async (incoming, outgoing) => {
        try {
          const chunks: Buffer[] = []
          for await (const chunk of incoming) chunks.push(Buffer.from(chunk))
          const method = incoming.method ?? 'GET'
          const request = new Request(`http://${incoming.headers.host}/bridge${incoming.url}`, {
            method,
            headers: incoming.headers as HeadersInit,
            ...(method !== 'GET' && method !== 'HEAD' ? { body: Buffer.concat(chunks) } : {}),
          })
          const response = await handleGateway(request)
          outgoing.statusCode = response.status
          response.headers.forEach((value, key) => outgoing.setHeader(key, value))
          if (response.body) {
            const reader = response.body.getReader()
            outgoing.on('close', () => { void reader.cancel().catch(() => {}) })
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              outgoing.write(value)
            }
          }
          outgoing.end()
        } catch {
          outgoing.statusCode = 502
          outgoing.end('{"message":"网关连接失败，请稍后重试"}')
        }
      })
    },
  }],
})
