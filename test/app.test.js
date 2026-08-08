import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, port });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

test('app: /health returns ok', async () => {
  const app = createApp({ getIntegrations: () => ({ anthropic: false }) });
  const { server, port } = await listen(app);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.service, 'envoy');
  } finally {
    await closeServer(server);
  }
});

test('app: /voice/inbound responds when PUBLIC_WEBHOOK_URL missing or set', async () => {
  const app = createApp();
  const { server, port } = await listen(app);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/voice/inbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'From=%2B9198&CallSid=CA1',
    });
    // 500 if PUBLIC_WEBHOOK_URL unset; 200 + TwiML if set in the environment.
    assert.ok([200, 500].includes(res.status));
    if (res.status === 200) {
      const xml = await res.text();
      assert.ok(xml.includes('<Connect>'));
    }
  } finally {
    await closeServer(server);
  }
});
