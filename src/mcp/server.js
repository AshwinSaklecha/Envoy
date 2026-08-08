import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { config } from '../config.js';
import { logger, redactPII } from '../logger.js';
import { buildUpiLink, cartTotals, readCart, searchAndAdd } from '../portal/zepto.js';
import { createDistrictPortal } from '../portal/district.js';

/**
 * Build the Envoy MCP server — genuine MCP tools Claude orchestrates.
 *
 * Tools implemented here (live against the DB):
 *   memory.get_profile / upsert_profile / log_action
 *   record_consent
 *
 * Portal / WhatsApp / receipt tools are registered but return honest
 * "not wired yet" / consent-gated responses until those chunks land.
 * Never silently mock a successful portal submit.
 *
 * @param {object} deps
 * @param {ReturnType<import('../db/index.js').openDb>} deps.db
 * @param {ReturnType<import('../session/consent.js').createConsentStore>} deps.consent
 * @param {ReturnType<import('../whatsapp/media-store.js').createMediaStore>|null} [deps.mediaStore]
 * @param {object} [deps.receipt]   { sendEmail({to,subject,text}), format? }
 * @param {object} [deps.notify]    { callUser({phone, caseId, reason}) }
 * @param {ReturnType<import('../portal/webcmd.js').createWebcmdRunner>|null} [deps.webcmd]
 */
export function createMcpServer({
  db,
  consent,
  mediaStore = null,
  whatsapp = null,
  receipt = null,
  notify = null,
  webcmd = null,
}) {
  const server = new McpServer({ name: 'envoy', version: '0.1.0' });
  const district = webcmd ? createDistrictPortal({ webcmd }) : null;

  function audit(event, detail, phone = null, sessionId = null) {
    let safe = null;
    if (detail) {
      try {
        safe = JSON.parse(redactPII(JSON.stringify(detail)));
      } catch {
        safe = { note: 'audit detail omitted (redaction failed)' };
      }
    }
    db.audit({ phone, sessionId, event, detail: safe });
  }

  function ok(data) {
    return {
      content: [{ type: 'text', text: JSON.stringify(data) }],
      structuredContent: data,
    };
  }

  function fail(message) {
    return {
      content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
      structuredContent: { error: message },
      isError: true,
    };
  }

  // ── Memory ──────────────────────────────────────────────────────────

  server.registerTool(
    'get_profile',
    {
      title: 'Get caller profile',
      description:
        'Load the remembered profile for a phone number (name, language, preferences, past actions). Call this at the start of every conversation.',
      inputSchema: {
        phone: z.string().describe('E.164 phone number, e.g. +9198…'),
      },
    },
    async ({ phone }) => {
      const profile = db.getProfile(phone);
      audit('tool_call', { tool: 'get_profile', found: Boolean(profile) }, phone);
      return ok(profile ?? { phone, found: false });
    }
  );

  server.registerTool(
    'upsert_profile',
    {
      title: 'Save caller profile',
      description:
        'Create or update the caller profile (name, address, language). Sensitive IDs are encrypted at rest. Use after learning the caller name/address, or after sync_site_address.',
      inputSchema: {
        phone: z.string(),
        name: z.string().optional(),
        address: z.string().optional(),
        sensitive_id: z.string().optional().describe('Sensitive ID (e.g. Aadhaar, PAN, passport); stored encrypted'),
        language: z.string().optional().describe('Sarvam language code, e.g. hi-IN'),
      },
    },
    async ({ phone, name, address, sensitive_id, language }) => {
      const profile = db.upsertProfile(phone, { name, address, sensitiveId: sensitive_id, language });
      const fields = [];
      if (name != null) fields.push('name');
      if (address != null) fields.push('address');
      if (sensitive_id != null) fields.push('sensitive_id');
      if (language != null) fields.push('language');
      audit('tool_call', { tool: 'upsert_profile', fields }, phone);
      return ok(profile);
    }
  );

  server.registerTool(
    'sync_site_address',
    {
      title: 'Import delivery address from Zepto/Blinkit into memory',
      description:
        'Read the delivery address currently selected on Zepto (or Blinkit) in the browser session, and save it to the caller profile for future calls (e.g. nearest cinema on District). Use when the caller says "Zepto pe mera address dikh raha hoga, save kar lo" / "save my Zepto address for later".',
      inputSchema: {
        phone: z.string().describe('Caller E.164 phone to save the address under'),
        site: z
          .enum(['zepto', 'blinkit'])
          .optional()
          .describe('Which grocery site to read. Default: zepto'),
      },
    },
    async ({ phone, site: siteName = 'zepto' }) => {
      if (!webcmd) return fail('webcmd runner not configured.');
      try {
        const { ZEPTO_ADDRESS_SCRIPT, parseStoredAddress, resolveSiteAddress } =
          await import('../portal/site-address.js');

        const homeUrl =
          siteName === 'blinkit' ? 'https://blinkit.com/' : 'https://www.zepto.com/';
        await webcmd.open(homeUrl);

        // The site stores the real address in localStorage. Read that first —
        // scraping the page yields the placeholder chip ("Other" / "-") or, on
        // a search results page, a product name.
        let address = null;
        try {
          address = parseStoredAddress(await webcmd.evalScript(ZEPTO_ADDRESS_SCRIPT));
        } catch (err) {
          logger.warn({ err: err.message, site: siteName }, 'stored address read failed');
        }

        // Fall back to the DOM only when storage gave us nothing usable.
        if (!address) {
          let locationResult = null;
          try {
            locationResult = await webcmd.site(siteName, 'location', []);
          } catch {
            /* location adapter is sparse; browser state is the better source */
          }
          try {
            await webcmd.find('user-address');
            await webcmd.click('user-address');
          } catch {
            /* already expanded or different UI */
          }
          address = resolveSiteAddress(locationResult, await webcmd.state());
        }

        if (!address) {
          return fail(
            `Could not read a clear delivery address from ${siteName}. Ask the caller to confirm their area/city, then upsert_profile.`
          );
        }

        if (!db.getProfile(phone)) db.upsertProfile(phone, {});
        const profile = db.upsertProfile(phone, { address });
        audit(
          'tool_call',
          { tool: 'sync_site_address', site: siteName, addressLen: address.length },
          phone
        );
        return ok({
          site: siteName,
          address,
          saved_to_profile: true,
          profile,
          spokenSummary: `Saved your ${siteName} delivery address for later: ${address}`,
        });
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  server.registerTool(
    'log_action',
    {
      title: 'Log a completed action',
      description: 'Log a completed action against the caller profile. Use this after successfully performing any task.',
      inputSchema: {
        phone: z.string(),
        kind: z.string().describe('Type of action, e.g. booking, cancellation, search, form_submit'),
        reference_no: z.string().optional(),
        summary: z.string().optional(),
      },
    },
    async ({ phone, kind, reference_no, summary }) => {
      if (!db.getProfile(phone)) {
        db.upsertProfile(phone, {});
      }
      const filing = db.addAction(phone, { type: kind, reference_no, summary });
      audit('tool_call', { tool: 'log_action', kind, reference_no }, phone);
      return ok(filing);
    }
  );

  // ── Consent ─────────────────────────────────────────────────────────

  server.registerTool(
    'record_consent',
    {
      title: 'Record submit consent',
      description:
        'Record that the caller explicitly consented to a submit ("Shall I submit? Say yes."). Required before any portal.* final submit.',
      inputSchema: {
        session_id: z.string().describe('Call/session id'),
        phone: z.string().optional(),
        summary: z.string().optional().describe('What they consented to'),
      },
    },
    async ({ session_id, phone, summary }) => {
      const entry = consent.grant(session_id, summary);
      audit('consent', { summary, at: entry.at }, phone, session_id);
      return ok({ consented: true, ...entry });
    }
  );

  // ── WhatsApp ────────────────────────────────────────────────────────

  server.registerTool(
    'fetch_latest_media',
    {
      title: 'Fetch latest WhatsApp media from caller',
      description:
        'Get metadata for the most recent image the caller sent on WhatsApp (path, content type). After reading fields with vision, the raw image should be deleted.',
      inputSchema: {
        phone: z.string(),
      },
    },
    async ({ phone }) => {
      if (!mediaStore) {
        return fail('WhatsApp media store not configured.');
      }
      const entry = mediaStore.getLatest(phone);
      audit('tool_call', { tool: 'fetch_latest_media', found: Boolean(entry) }, phone);
      if (!entry) {
        return ok({
          found: false,
          hint: 'Ask the caller to send the document photo on WhatsApp, then call this again.',
        });
      }
      return ok({
        found: true,
        phone: entry.phone,
        contentType: entry.contentType,
        receivedAt: entry.receivedAt,
        path: entry.path,
      });
    }
  );

  server.registerTool(
    'extract_document_fields',
    {
      title: 'Extract fields from document image/PDF',
      description:
        'Run vision on the caller\'s latest WhatsApp media (or an absolute path) and return extracted fields. Saves name/address into the profile when phone is provided. Deletes raw media after extraction when from WhatsApp store.',
      inputSchema: {
        phone: z.string().optional(),
        path: z.string().optional().describe('Absolute file path if not using WhatsApp store'),
      },
    },
    async ({ phone, path: filePath }) => {
      try {
        const { extractDocumentFields } = await import('../whatsapp/vision.js');
        let buffer;
        let mediaType = 'image/jpeg';
        let fromStore = false;

        if (filePath) {
          const fs = await import('node:fs');
          if (!fs.existsSync(filePath)) return fail(`File not found: ${filePath}`);
          buffer = fs.readFileSync(filePath);
          mediaType = filePath.toLowerCase().endsWith('.pdf')
            ? 'application/pdf'
            : filePath.toLowerCase().endsWith('.png')
              ? 'image/png'
              : 'image/jpeg';
        } else if (phone && mediaStore) {
          const entry = mediaStore.readLatest(phone);
          if (!entry) {
            return fail(
              'No WhatsApp media for this phone. Ask them to send the document photo first.'
            );
          }
          buffer = entry.buffer;
          mediaType = entry.contentType || 'image/jpeg';
          fromStore = true;
        } else {
          return fail('Provide phone (with media in store) or path.');
        }

        const result = await extractDocumentFields({
          imageBuffer: buffer,
          mediaType,
        });

        if (phone && result.fields) {
          if (!db.getProfile(phone)) db.upsertProfile(phone, {});
          db.upsertProfile(phone, {
            name: result.fields.name || undefined,
            address: result.fields.address || undefined,
            sensitiveId: result.sensitiveId || undefined,
          });
        }

        if (fromStore && phone) {
          mediaStore.deleteLatest(phone);
        }

        audit(
          'tool_call',
          {
            tool: 'extract_document_fields',
            provider: result.provider,
            hasName: Boolean(result.fields.name),
            hasSensitiveId: Boolean(result.sensitiveId),
          },
          phone || null
        );

        // Never return full sensitive ID to the model context — only masked.
        return ok({
          provider: result.provider,
          spokenSummary: result.spokenSummary,
          fields: {
            document_type: result.fields.document_type,
            name: result.fields.name,
            document_id_masked: result.sensitiveId
              ? `****-****-${String(result.sensitiveId).slice(-4)}`
              : (result.fields.document_id ?? null),
            has_document_id: Boolean(result.fields.document_id),
            address: result.fields.address,
            date: result.fields.date,
            other_fields: result.fields.other_fields,
          },
          saved_to_profile: Boolean(phone),
          raw_media_deleted: fromStore,
        });
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  server.registerTool(
    'delete_media',
    {
      title: 'Delete raw WhatsApp media',
      description:
        'Delete the caller raw document image after field extraction (privacy contract).',
      inputSchema: { phone: z.string() },
    },
    async ({ phone }) => {
      if (!mediaStore) return fail('WhatsApp media store not configured.');
      const deleted = mediaStore.deleteLatest(phone);
      audit('tool_call', { tool: 'delete_media', deleted }, phone);
      return ok({ deleted });
    }
  );

  // ── Generic browser (webcmd) — any URL, no site-specific hardcoding ─

  function truncateOut(s, max = 12000) {
    const t = String(s ?? '');
    return t.length <= max ? t : `${t.slice(0, max)}\n…[truncated]`;
  }

  /**
   * Read the Zepto cart back and confirm the add actually landed.
   *
   * @param {any} addResult raw result from the add-to-cart adapter
   * @returns {Promise<{ok: boolean, message?: string, item_count?: number, total?: number, items?: object[]}>}
   */
  async function verifyZeptoCart(addResult) {
    const claimed = Array.isArray(addResult) ? addResult[0] : addResult;
    let rows = [];
    try {
      const cart = await webcmd.site('zepto', 'cart', []);
      rows = Array.isArray(cart) ? cart : [];
    } catch (err) {
      // The adapter throws EMPTY_RESULT on an empty cart, which is exactly the
      // failure we are looking for rather than an error to surface verbatim.
      if (!/EMPTY_RESULT|returned no data/i.test(err.message)) {
        return {
          ok: false,
          message: `Added the item but could not read the cart back to confirm it: ${err.message}`,
        };
      }
    }

    if (!rows.length) {
      return {
        ok: false,
        message:
          'Zepto reported the item was added but the cart is still empty — this means no delivery address is selected on the account. Tell the caller you need their delivery address confirmed before you can build the order; do NOT tell them the item is in the cart.',
      };
    }

    const item_count = rows.reduce((sum, row) => sum + Number(row.quantity || 0), 0);
    const total = rows.reduce(
      (sum, row) => sum + Number(row.price || 0) * Number(row.quantity || 0),
      0
    );
    return {
      ok: true,
      item_count,
      total,
      items: rows.map((r) => ({ title: r.title, quantity: r.quantity, price: r.price })),
      claimed_product_id: claimed?.product_id,
    };
  }

  function isFinalSiteCommand(command) {
    const normalized = String(command ?? '').toLowerCase().replace(/[_\s]+/g, '-');
    if (!normalized || normalized === 'add-to-cart') return false;
    return [
      'checkout',
      'submit',
      'confirm',
      'book',
      'reserve',
      'purchase',
      'pay',
      'place-order',
      'order-now',
      'finalize',
    ].some((token) => normalized === token || normalized.includes(`-${token}`));
  }

  server.registerTool(
    'browser_open',
    {
      title: 'Open URL in browser',
      description:
        'Open any URL in the webcmd browser session. Use this to inspect and act on live pages (forms, portals). Discover fields via browser_state — do not assume selectors.',
      inputSchema: {
        url: z.string().url(),
      },
    },
    async ({ url }) => {
      if (!webcmd) return fail('webcmd browser runner not configured.');
      try {
        const out = await webcmd.open(url);
        audit('tool_call', { tool: 'browser_open', url });
        return ok({ opened: url, output: truncateOut(out) });
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  server.registerTool(
    'browser_state',
    {
      title: 'Read browser page state',
      description:
        'Snapshot interactive elements on the current page (refs/labels). Call this before fill/click. Use returned refs or visible labels as targets.',
      inputSchema: {},
    },
    async () => {
      if (!webcmd) return fail('webcmd browser runner not configured.');
      try {
        const out = await webcmd.state();
        audit('tool_call', { tool: 'browser_state' });
        return ok({ state: truncateOut(out) });
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  server.registerTool(
    'browser_find',
    {
      title: 'Find elements on page',
      description: 'Search the current page for controls matching a query string.',
      inputSchema: {
        query: z.string(),
      },
    },
    async ({ query }) => {
      if (!webcmd) return fail('webcmd browser runner not configured.');
      try {
        const out = await webcmd.find(query);
        audit('tool_call', { tool: 'browser_find', query });
        return ok({ result: truncateOut(out) });
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  server.registerTool(
    'browser_fill',
    {
      title: 'Fill a form field',
      description:
        'Fill/type into a field identified by a numeric ref from browser_state or a visible label/CSS selector. Inspect state first.',
      inputSchema: {
        target: z.string().describe('Ref number or label/selector from browser_state'),
        text: z.string(),
      },
    },
    async ({ target, text }) => {
      if (!webcmd) return fail('webcmd browser runner not configured.');
      try {
        let out;
        try {
          out = await webcmd.fill(target, text);
        } catch {
          out = await webcmd.type(target, text);
        }
        audit('tool_call', { tool: 'browser_fill', target });
        return ok({ filled: target, output: truncateOut(out) });
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  server.registerTool(
    'browser_click',
    {
      title: 'Click a page control',
      description:
        'Click a control by ref or label. For final Submit/Send on any form that takes an irreversible action (purchases, bookings, submissions), pass session_id and is_submit=true. Requires record_consent first.',
      inputSchema: {
        target: z.string(),
        session_id: z
          .string()
          .optional()
          .describe('Required when is_submit=true'),
        is_submit: z
          .boolean()
          .optional()
          .describe('True if this click submits the form / finalizes filing'),
      },
    },
    async ({ target, session_id, is_submit }) => {
      if (!webcmd) return fail('webcmd browser runner not configured.');
      if (is_submit) {
        if (!session_id) {
          return fail('session_id required for submit clicks. Call record_consent first.');
        }
        try {
          consent.require(session_id);
        } catch (err) {
          return fail(err.message);
        }
      }
      try {
        const out = await webcmd.click(target);
        audit('tool_call', {
          tool: 'browser_click',
          target,
          is_submit: Boolean(is_submit),
        });
        return ok({ clicked: target, is_submit: Boolean(is_submit), output: truncateOut(out) });
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  // ── Zepto (deterministic one-shot ordering) ─────────────────────────

  server.registerTool(
    'zepto_order',
    {
      title: 'Search Zepto and add an item to the cart',
      description:
        'THE way to put anything in the Zepto cart. One call searches Zepto for the item, picks the product that actually matches what the caller said, adds it, and confirms against the real cart. Use this whenever the caller asks to search for, add, order or buy something — do NOT chain webcmd_site search/add-to-cart by hand. Returns the item added and the verified cart with its exact total.',
      inputSchema: {
        item: z
          .string()
          .describe('What the caller asked for, in their words, e.g. "lays chips" or "amul milk"'),
        quantity: z.number().int().min(1).max(12).optional().describe('Defaults to 1'),
      },
    },
    async ({ item, quantity }) => {
      if (!webcmd) return fail('webcmd runner not configured.');
      try {
        const result = await searchAndAdd(webcmd, { item, quantity: quantity ?? 1 });
        audit('tool_call', {
          tool: 'zepto_order',
          item,
          ok: result.ok,
          reason: result.reason,
        });
        if (!result.ok) {
          if (result.reason === 'no_match') {
            return ok({
              added: false,
              message: result.message,
              alternatives: result.alternatives,
              next: 'Read these options to the caller and ask which one they want.',
            });
          }
          return fail(result.message);
        }
        return ok(result);
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  server.registerTool(
    'zepto_cart',
    {
      title: 'Read the Zepto cart',
      description:
        'Read the real Zepto cart: every line item and the exact total in rupees. Use this before quoting any amount to the caller. Never estimate a total.',
      inputSchema: {},
    },
    async () => {
      if (!webcmd) return fail('webcmd runner not configured.');
      try {
        const rows = await readCart(webcmd);
        const totals = cartTotals(rows);
        audit('tool_call', { tool: 'zepto_cart', item_count: totals.item_count });
        if (!totals.item_count) {
          return ok({ empty: true, message: 'The Zepto cart is empty.', ...totals });
        }
        return ok(totals);
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  server.registerTool(
    'zepto_payment_link',
    {
      title: 'Send the Zepto payment link on WhatsApp',
      description:
        'Read the real cart total and send the caller a UPI payment link for exactly that amount on WhatsApp. Call this only after the caller has confirmed they want to pay. The amount is taken from the cart, never from you.',
      inputSchema: {
        phone: z.string().describe('Caller phone in E.164, e.g. +9170...'),
      },
    },
    async ({ phone }) => {
      if (!webcmd) return fail('webcmd runner not configured.');
      if (!whatsapp?.sendMessage) return fail('WhatsApp not configured. Link was NOT sent.');
      try {
        const totals = cartTotals(await readCart(webcmd));
        if (!totals.item_count) {
          return fail('The Zepto cart is empty — there is nothing to pay for yet.');
        }

        const link = buildUpiLink({
          vpa: config.upi.vpa,
          name: config.upi.payeeName,
          amount: totals.total,
          note: 'Zepto order via Envoy',
        });
        const lines = totals.items.map(
          (i) => `• ${i.title} × ${i.quantity} — ₹${i.price * i.quantity}`
        );
        const text = [
          'Your Zepto order',
          ...lines,
          `Total: ₹${totals.total}`,
          '',
          `Pay here: ${link}`,
        ].join('\n');

        const result = await whatsapp.sendMessage(phone, text);
        audit('tool_call', { tool: 'zepto_payment_link', total: totals.total }, phone);
        if (result.ok === false) {
          return fail(
            `WhatsApp rejected the payment link: ${result.errorCode ? `error ${result.errorCode} — ` : ''}${result.error ?? result.errorMessage ?? 'unknown error'}`
          );
        }
        return ok({ sent: true, total: totals.total, items: totals.items, link });
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  // ── Site adapters (webcmd structured commands) ──────────────────────

  server.registerTool(
    'webcmd_site',
    {
      title: 'Run a webcmd site adapter command',
      description:
        'Run a structured command on a supported site (100+ sites: zepto, blinkit, bigbasket, amazon-in, google, booking, youtube, etc.). Returns structured JSON. Much faster and more reliable than raw browser automation. Example: webcmd_site("zepto", "search", ["lays"]) or webcmd_site("google", "search", ["best flights to goa"]). Use webcmd_site_help to discover available commands for a site.',
      inputSchema: {
        site: z.string().describe('Site adapter name, e.g. "zepto", "google", "blinkit", "amazon-in"'),
        command: z.string().describe('Command to run, e.g. "search", "add-to-cart", "cart", "checkout", "login"'),
        args: z.array(z.string()).optional().describe('Positional arguments for the command'),
        session_id: z.string().optional().describe('Required for checkout/book/submit/pay/final commands after record_consent.'),
        is_submit: z.boolean().optional().describe('Set true for irreversible purchase, booking, payment, or submit actions.'),
      },
    },
    async ({ site: siteName, command, args, session_id, is_submit }) => {
      if (!webcmd) return fail('webcmd runner not configured.');
      const needsConsent = Boolean(is_submit) || isFinalSiteCommand(command);
      if (needsConsent) {
        if (!session_id) {
          return fail(
            'session_id required for final site actions. Confirm details with the caller and call record_consent first.'
          );
        }
        try {
          consent.require(session_id);
        } catch (err) {
          return fail(err.message);
        }
      }
      try {
        const result = await webcmd.site(siteName, command, args ?? []);
        audit('tool_call', {
          tool: 'webcmd_site',
          site: siteName,
          command,
          final: needsConsent,
        });

        // Zepto reports `{ok: true, "Added to cart"}` even when nothing was
        // added — which happens whenever no delivery address is selected. Left
        // unchecked the caller is told their item is in the basket and only
        // finds out at the payment step. Confirm against the real cart.
        if (siteName === 'zepto' && command === 'add-to-cart') {
          const verdict = await verifyZeptoCart(result);
          if (!verdict.ok) return fail(verdict.message);
          return ok({ site: siteName, command, result, cart_verified: verdict });
        }

        return ok({ site: siteName, command, result: typeof result === 'string' ? truncateOut(result) : result });
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  server.registerTool(
    'webcmd_site_help',
    {
      title: 'Discover site adapter commands',
      description:
        'Show available commands for a webcmd site adapter. Use this when you want to know what actions are possible on a specific site. Example: webcmd_site_help("zepto") shows search, add-to-cart, cart, checkout, etc.',
      inputSchema: {
        site: z.string().describe('Site adapter name, e.g. "zepto", "google", "blinkit"'),
      },
    },
    async ({ site: siteName }) => {
      if (!webcmd) return fail('webcmd runner not configured.');
      try {
        const help = await webcmd.siteHelp(siteName);
        audit('tool_call', { tool: 'webcmd_site_help', site: siteName });
        return ok({ site: siteName, help: truncateOut(help) });
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  server.registerTool(
    'webcmd_screenshot',
    {
      title: 'Take a browser screenshot',
      description:
        'Capture a screenshot of the current browser page and save it to disk. Returns filePath, which you pass straight to send_whatsapp_media.',
      inputSchema: {},
    },
    async () => {
      if (!webcmd) return fail('webcmd runner not configured.');
      try {
        const dir = path.resolve('data', 'screenshots');
        fs.mkdirSync(dir, { recursive: true });
        const filePath = path.join(dir, `shot-${Date.now()}.png`);

        // webcmd streams the PNG to stdout as base64 and accepts no output
        // path, but WhatsApp media needs a real file — so decode it ourselves.
        const base64 = String(await webcmd.screenshot()).replace(/\s+/g, '');
        if (!/^[A-Za-z0-9+/=]+$/.test(base64) || base64.length < 100) {
          return fail('Screenshot did not produce an image.');
        }
        fs.writeFileSync(filePath, Buffer.from(base64, 'base64'));

        const { size } = fs.statSync(filePath);
        audit('tool_call', { tool: 'webcmd_screenshot', bytes: size });
        return ok({ filePath, bytes: size });
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  // ── Receipts ────────────────────────────────────────────────────────

  server.registerTool(
    'send_email_receipt',
    {
      title: 'Send email receipt',
      description:
        'Email the caller a filing receipt with the official reference number. Requires RESEND_API_KEY.',
      inputSchema: {
        to: z.string().describe('Email address'),
        kind: z.string().optional().describe('Type of action, e.g. booking, search, form_submit'),
        reference_no: z.string(),
        summary: z.string().optional(),
        name: z.string().optional(),
        phone: z.string().optional(),
      },
    },
    async ({ to, kind, reference_no, summary, name, phone }) => {
      if (!receipt?.sendEmail) {
        return fail('Email receipt not configured (RESEND_API_KEY). Email was NOT sent.');
      }
      const text = receipt.format
        ? receipt.format({ name, kind, reference_no, summary })
        : `Envoy receipt\nType: ${kind}\nReference: ${reference_no}`;
      const result = await receipt.sendEmail({
        to,
        subject: `Envoy receipt — ${reference_no}`,
        text,
      });
      audit('tool_call', { tool: 'send_email_receipt', ok: result.ok }, phone);
      if (!result.ok) return fail(result.error);
      return ok(result);
    }
  );

  server.registerTool(
    'send_whatsapp_receipt',
    {
      title: 'Send WhatsApp receipt',
      description: 'Send the official reference number to the caller on WhatsApp.',
      inputSchema: {
        phone: z.string(),
        kind: z.string().optional().describe('Type of action'),
        reference_no: z.string(),
        summary: z.string().optional(),
        name: z.string().optional(),
      },
    },
    async ({ phone, kind, reference_no, summary, name }) => {
      if (!whatsapp?.sendMessage) {
        return fail('WhatsApp not configured. Receipt was NOT sent.');
      }
      const text = [
        'Envoy receipt',
        name ? `Name: ${name}` : null,
        `Type: ${kind}`,
        `Reference: ${reference_no}`,
        summary ? `Summary: ${summary}` : null,
        'Keep this number to track your case.',
      ]
        .filter(Boolean)
        .join('\n');
      const result = await whatsapp.sendMessage(phone, text);
      audit('tool_call', { tool: 'send_whatsapp_receipt', ok: result.ok !== false }, phone);
      if (result.ok === false) return fail(result.error);
      return ok({ sent: true, ...result });
    }
  );

  server.registerTool(
    'send_whatsapp_message',
    {
      title: 'Send WhatsApp message',
      description: 'Send an arbitrary text message, payment link, or URL to the caller on WhatsApp.',
      inputSchema: {
        phone: z.string(),
        text: z.string().describe('The text or URL to send'),
      },
    },
    async ({ phone, text }) => {
      if (!whatsapp?.sendMessage) {
        return fail('WhatsApp not configured. Message was NOT sent.');
      }
      const result = await whatsapp.sendMessage(phone, text);
      audit('tool_call', { tool: 'send_whatsapp_message', ok: result.ok }, phone);
      if (!result.ok) return fail(result.error);
      return ok(result);
    }
  );

  server.registerTool(
    'send_whatsapp_media',
    {
      title: 'Send WhatsApp media (screenshot)',
      description: 'Send a local image file (like a screenshot) to the user via WhatsApp.',
      inputSchema: {
        phone: z.string(),
        filePath: z.string().describe('Absolute path to the image file (e.g., returned from webcmd_screenshot)'),
        text: z.string().optional().describe('Optional caption text'),
      },
    },
    async ({ phone, filePath, text }) => {
      if (!whatsapp?.sendMessage) {
        return fail('WhatsApp not configured. Media was NOT sent.');
      }
      if (!config.publicWebhookUrl) {
        return fail('PUBLIC_WEBHOOK_URL not configured. Cannot host image for Twilio.');
      }

      try {
        if (!fs.existsSync(filePath)) {
          return fail(`File not found: ${filePath}`);
        }

        const resolvedPath = path.resolve(filePath);
        const stat = fs.statSync(resolvedPath);
        if (!stat.isFile()) {
          return fail(`Not a file: ${filePath}`);
        }

        const ext = path.extname(resolvedPath).toLowerCase();
        const allowedExts = new Set(['.png', '.jpg', '.jpeg', '.webp']);
        if (!allowedExts.has(ext)) {
          return fail('Only PNG, JPG, JPEG, or WEBP images can be sent over WhatsApp media.');
        }

        const maxBytes = 5 * 1024 * 1024;
        if (stat.size > maxBytes) {
          return fail('Image is too large for WhatsApp media. Keep screenshots under 5 MB.');
        }

        const publicDir = path.join(process.cwd(), 'public', 'media');
        if (!fs.existsSync(publicDir)) {
          fs.mkdirSync(publicDir, { recursive: true });
        }

        const filename = `screenshot_${Date.now()}_${crypto.randomUUID()}${ext}`;
        const publicFilepath = path.join(publicDir, filename);

        fs.copyFileSync(resolvedPath, publicFilepath);

        // Construct the public URL for Twilio to download
        const url = new URL('/public/media/' + filename, config.publicWebhookUrl).toString();

        const result = await whatsapp.sendMessage(phone, text || 'Here is your screenshot.', url);
        audit('tool_call', { tool: 'send_whatsapp_media', ok: result.ok, filename }, phone);
        if (!result.ok) {
          try {
            fs.unlinkSync(publicFilepath);
          } catch {
            /* ignore */
          }
          return fail(result.error);
        }
        const cleanupTimer = setTimeout(() => {
          try {
            fs.unlinkSync(publicFilepath);
          } catch {
            /* ignore */
          }
        }, 10 * 60 * 1000);
        cleanupTimer.unref?.();
        return ok({ ...result, mediaUrl: url, expiresInSeconds: 600 });
      } catch (err) {
        return fail(err.message);
      }
    }
  );

  // ── Outbound notify ─────────────────────────────────────────────────

  server.registerTool(
    'call_number',
    {
      title: 'Call a phone number',
      description:
        'Place an outbound Twilio call to any phone number. The call opens the same AI voice loop, so the AI can have a conversation with whoever answers. Use this to call the user back, call businesses, restaurants, customer support lines, etc.',
      inputSchema: {
        phone: z.string(),
        reason: z
          .string()
          .optional()
          .describe('e.g. status_update | overdue | resolved'),
      },
    },
    async ({ phone, reason }) => {
      if (!notify?.callUser) {
        return fail(
          'Outbound caller not configured (need Twilio voice + PUBLIC_WEBHOOK_URL). Call was NOT placed.'
        );
      }
      const result = await notify.callUser({
        phone,
        reason: reason || 'status_update',
      });
      audit('tool_call', { tool: 'call_number', ok: result.ok }, phone);
      if (!result.ok) return fail(result.error);
      return ok(result);
    }
  );

  return server;
}
