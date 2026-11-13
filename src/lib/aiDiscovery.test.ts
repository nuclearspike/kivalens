import { test } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

// The release gate builds dist before testing, so it also exercises real HTTP.
test('public documentation has bounded content, truthful routes and discoverable alternatives', () => {
  execFileSync(process.execPath, ['scripts/test-ai-discovery.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, ...(existsSync('dist/index.html') ? { DISCOVERY_RUNTIME: process.cwd() } : {}) },
    stdio: 'pipe',
    timeout: 20000,
  })
}, 25000)
