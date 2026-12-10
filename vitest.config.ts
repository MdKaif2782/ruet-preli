import { defineConfig } from 'vitest/config'
import { cloudflareTest } from '@cloudflare/vitest-plugin'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['test/**/*.test.ts'], exclude: ['test/status.test.ts', 'test/session.test.ts'] } },
      {
        plugins: [cloudflareTest({ remoteBindings: false, wrangler: { configPath: './wrangler.jsonc' } })],
        test: { name: 'workers', include: ['test/status.test.ts', 'test/session.test.ts'], testTimeout: 8000 },
      },
    ],
  },
})
