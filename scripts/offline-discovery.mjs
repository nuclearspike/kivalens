// Test-only preload: no catalog or paid service calls during HTTP discovery checks.
globalThis.fetch = async () => new Response('Offline verification', { status: 503 })
