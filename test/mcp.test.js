import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { openDb } from '../src/db/index.js';
import { createConsentStore } from '../src/session/consent.js';
import { createMcpServer } from '../src/mcp/server.js';
import { config } from '../src/config.js';

const KEY = crypto.randomBytes(32).toString('base64');

async function withClient(fn, deps = {}) {
  const db = openDb({ path: ':memory:', encryptionKey: KEY });
  const consent = createConsentStore();
  const server = createMcpServer({ db, consent, ...deps });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-orch', version: '0.0.1' });
  await server.connect(serverT);
  await client.connect(clientT);
  try {
    await fn({ client, db, consent });
  } finally {
    await client.close();
    await server.close();
    db.close();
  }
}

async function call(client, name, args) {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content?.[0]?.text;
  const data = text ? JSON.parse(text) : res.structuredContent;
  return { res, data };
}

test('mcp: lists expected tools', async () => {
  await withClient(async ({ client }) => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.ok(names.includes('get_profile'), 'has get_profile');
    assert.ok(names.includes('upsert_profile'), 'has upsert_profile');
    assert.ok(names.includes('log_action'), 'has log_action');
    assert.ok(names.includes('record_consent'), 'has record_consent');
    assert.ok(names.includes('send_email_receipt'), 'has send_email_receipt');
    assert.ok(names.includes('send_whatsapp_receipt'), 'has send_whatsapp_receipt');
    assert.ok(names.includes('call_number'), 'has call_number');
    assert.ok(names.includes('browser_open'), 'has browser_open');
    assert.ok(names.includes('browser_fill'), 'has browser_fill');
    assert.ok(names.includes('browser_click'), 'has browser_click');
    assert.ok(names.includes('webcmd_site'), 'has webcmd_site');
    assert.ok(names.includes('webcmd_site_help'), 'has webcmd_site_help');
    assert.ok(names.includes('webcmd_screenshot'), 'has webcmd_screenshot');
    assert.ok(names.includes('sync_site_address'), 'has sync_site_address');
    assert.equal(
      names.filter((name) => name === 'send_whatsapp_message').length,
      1,
      'send_whatsapp_message registered once'
    );
    // Government tools should be gone
    assert.ok(!names.includes('file_grievance'), 'no file_grievance');
    assert.ok(!names.includes('case_create'), 'no case_create');
    assert.ok(!names.includes('case_check_status'), 'no case_check_status');
    assert.ok(!names.includes('case_escalate'), 'no case_escalate');
    assert.ok(!names.includes('call_user'), 'no call_user (renamed to call_number)');
  });
});

test('mcp: webcmd_site requires consent for final actions', async () => {
  const calls = [];
  const webcmd = {
    site: async (site, command, args) => {
      calls.push({ site, command, args });
      return { ok: true, site, command };
    },
  };

  await withClient(async ({ client, consent }) => {
    const search = await call(client, 'webcmd_site', {
      site: 'zepto',
      command: 'search',
      args: ['milk'],
    });
    assert.equal(Boolean(search.res.isError), false);
    assert.equal(calls.length, 1);

    const blocked = await call(client, 'webcmd_site', {
      site: 'zepto',
      command: 'checkout',
      args: [],
    });
    assert.equal(blocked.res.isError, true);
    assert.match(blocked.data.error, /record_consent|session_id/);
    assert.equal(calls.length, 1, 'checkout did not run before consent');

    consent.grant('CA123', 'User confirmed checkout');
    const allowed = await call(client, 'webcmd_site', {
      site: 'zepto',
      command: 'checkout',
      args: [],
      session_id: 'CA123',
    });
    assert.equal(Boolean(allowed.res.isError), false);
    assert.equal(calls.length, 2);
  }, { webcmd });
});

test('mcp: send_whatsapp_media publishes safe image URL', async () => {
  const prevPublicUrl = config.publicWebhookUrl;
  config.publicWebhookUrl = 'https://demo.example.com';

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envoy-shot-'));
  const imagePath = path.join(dir, 'seat-map.png');
  fs.writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const sent = [];
  let publishedPath = null;
  const whatsapp = {
    sendMessage: async (phone, text, mediaUrl) => {
      sent.push({ phone, text, mediaUrl });
      return { ok: true, sid: 'SM123', status: 'queued' };
    },
  };

  try {
    await withClient(async ({ client }) => {
      const { res, data } = await call(client, 'send_whatsapp_media', {
        phone: '+919876543210',
        filePath: imagePath,
        text: 'Seat map',
      });
      assert.equal(Boolean(res.isError), false);
      assert.equal(data.sid, 'SM123');
      assert.equal(sent.length, 1);
      assert.match(sent[0].mediaUrl, /^https:\/\/demo\.example\.com\/public\/media\/screenshot_/);
      assert.equal(data.expiresInSeconds, 600);
      const publishedName = path.basename(new URL(sent[0].mediaUrl).pathname);
      publishedPath = path.join(process.cwd(), 'public', 'media', publishedName);
    }, { whatsapp });
  } finally {
    if (publishedPath && fs.existsSync(publishedPath)) {
      fs.unlinkSync(publishedPath);
    }
    const publicMediaDir = path.join(process.cwd(), 'public', 'media');
    if (fs.existsSync(publicMediaDir) && fs.readdirSync(publicMediaDir).length === 0) {
      fs.rmdirSync(publicMediaDir);
    }
    config.publicWebhookUrl = prevPublicUrl;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mcp: memory round-trip via real MCP protocol', async () => {
  await withClient(async ({ client }) => {
    const phone = '+919811122233';
    const { data: up } = await call(client, 'upsert_profile', {
      phone,
      name: 'Lakshmi',
      language: 'hi-IN',
    });
    assert.equal(up.name, 'Lakshmi');

    const { data: got } = await call(client, 'get_profile', { phone });
    assert.equal(got.name, 'Lakshmi');
    assert.equal(got.language, 'hi-IN');
  });
});

test('mcp: sync_site_address reads Zepto UI and saves profile address', async () => {
  const calls = [];
  const webcmd = {
    site: async (site, command) => {
      calls.push(['site', site, command]);
      return [{ selected: true, label: '', area: '', city: '', pincode: '' }];
    },
    open: async (url) => {
      calls.push(['open', url]);
      return 'ok';
    },
    find: async (q) => {
      calls.push(['find', q]);
      return 'ok';
    },
    click: async (t) => {
      calls.push(['click', t]);
      return 'ok';
    },
    state: async () => {
      calls.push(['state']);
      return `
        [4]<button aria-haspopup=dialog aria-label=Other />
          [2]<h3 data-testid=user-address />
            <span>Other</span>
            <span>-</span>
            <span>Scaler, 4711 Velankani Drive, Electronics City Phase 1, Bengaluru</span>
      `;
    },
  };

  await withClient(async ({ client, db }) => {
    const phone = '+917014472677';
    const { res, data } = await call(client, 'sync_site_address', {
      phone,
      site: 'zepto',
    });
    assert.equal(Boolean(res.isError), false);
    assert.match(data.address, /Electronics City/i);
    assert.equal(data.saved_to_profile, true);
    const profile = db.getProfile(phone);
    assert.match(profile.address, /Scaler/i);
    assert.ok(calls.some((c) => c[0] === 'open'));
    assert.ok(calls.some((c) => c[0] === 'state'));
  }, { webcmd });
});

test('mcp: log_action records an action', async () => {
  await withClient(async ({ client }) => {
    const phone = '+919822233344';
    await call(client, 'upsert_profile', { phone, name: 'Test' });
    const { data } = await call(client, 'log_action', {
      phone,
      kind: 'booking',
      reference_no: 'BK-001',
      summary: 'Restaurant booked at Toscano',
    });
    assert.equal(data.reference_no, 'BK-001');

    const { data: profile } = await call(client, 'get_profile', { phone });
    assert.ok(profile.actions.length >= 1);
    assert.ok(profile.actions.some((a) => a.reference_no === 'BK-001'));
  });
});

test('mcp: consent round-trip', async () => {
  await withClient(async ({ client }) => {
    const { data } = await call(client, 'record_consent', {
      session_id: 'sess-test',
      phone: '+919800000099',
      summary: 'User agreed to book the table',
    });
    assert.equal(data.consented, true);
  });
});
