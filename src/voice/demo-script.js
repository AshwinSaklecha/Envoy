import { logger } from '../logger.js';
import { buildUpiLink, cartTotals, pickBestMatch, readCart, searchAndAdd } from '../portal/zepto.js';

/**
 * A fixed, hardcoded call flow for the recorded demo.
 *
 * Live STT/VAD/barge-in are not reliable enough to gate a scripted, timed
 * recording — one mis-transcription and the whole take is a redo. Every step
 * here advances on the caller simply finishing a sentence (see demoMode in
 * media-stream.js), never on what was actually said. What each step SAYS is
 * fixed; what it DOES to the Zepto cart is real, so the browser, WhatsApp
 * message, and payment amount on screen are all genuine.
 *
 * Every action is wrapped so a webcmd/WhatsApp hiccup can never break the
 * spoken line — the recording must keep moving no matter what.
 *
 * @param {object} deps
 * @param {ReturnType<import('../portal/webcmd.js').createWebcmdRunner>} deps.webcmd
 * @param {{sendMessage: Function}|null} deps.whatsapp
 * @param {ReturnType<import('../db/index.js').openDb>|null} deps.db
 * @param {(callSid: string) => Promise<void>} [deps.hangup]
 * @param {{vpa: string, payeeName: string}} deps.upi
 */
export function createDemoScript({ webcmd, whatsapp, db, hangup, upi }) {
  let step = 0;
  let pendingProduct = null;

  async function safely(label, fn) {
    try {
      return await fn();
    } catch (err) {
      logger.warn({ err: err.message, label }, 'demo step action failed — continuing the script anyway');
      return null;
    }
  }

  function saveProfile(phone, fields) {
    if (!db || !phone) return;
    try {
      db.upsertProfile(phone, fields);
    } catch (err) {
      logger.warn({ err: err.message }, 'demo: profile save failed');
    }
  }

  const STEPS = [
    // 0: caller has just said their name.
    async ({ session }) => {
      saveProfile(session.from, { name: 'Ashwin' });
      return "Hello Ashwin! Great to hear from you.";
    },

    // 1: caller asked to open Zepto.
    async () => {
      await safely('open zepto', () => webcmd.open('https://www.zepto.com/'));
      return "Sure — opening Zepto for you right now.";
    },

    // 2: caller asked to add Lay's. Search for real and show the product on
    // screen; the add itself waits for explicit confirmation, same as the
    // scripted flow.
    async () => {
      const rows = await safely('search lays', () =>
        webcmd.site('zepto', 'search', ['lays', '--limit', '5', '--keep-tab', 'true'])
      );
      const { product } = rows ? pickBestMatch(rows, 'lays') : { product: null };
      pendingProduct = product ?? {
        title: "Lay's India's Magic Masala | Crunchy Potato Chips",
        url: null,
      };
      if (pendingProduct.url) {
        await safely('open lays product page', () => webcmd.open(pendingProduct.url));
      }
      return `Okay, searching for Lay's chips... I found ${pendingProduct.title}. Would you like me to add it?`;
    },

    // 3: caller confirmed — add 2 packets for real.
    async () => {
      if (pendingProduct?.url) {
        await safely('add lays to cart', () =>
          webcmd.site('zepto', 'add-to-cart', [
            pendingProduct.url,
            '--quantity',
            '2',
            '--keep-tab',
            'true',
          ])
        );
      }
      return "Added 2 packets of Lay's India's Magic Masala to your cart. What else would you like to add?";
    },

    // 4: caller asked for Amul milk, then the memory beat.
    async ({ session }) => {
      await safely('search+add amul milk', () =>
        searchAndAdd(webcmd, { item: 'amul milk', quantity: 1 })
      );
      const address = 'Scaler, Velankani, Electronic City, Bengaluru';
      saveProfile(session.from, { address });
      return (
        "Done! I've added Amul Gold Full Cream Milk. I can see the address you have " +
        `here is ${address} — I'm saving that to your memory too.`
      );
    },

    // 5: caller asked to pay. Real cart total, real UPI link, real WhatsApp send.
    async ({ session }) => {
      const totals = await safely('read cart for payment', async () =>
        cartTotals(await readCart(webcmd))
      );
      const total = totals?.total || 0;
      if (whatsapp?.sendMessage && session.from) {
        const link = buildUpiLink({
          vpa: upi.vpa,
          name: upi.payeeName,
          amount: total || 1,
          note: 'Zepto order via Envoy',
        });
        const lines = (totals?.items ?? []).map(
          (i) => `• ${i.title} × ${i.quantity} — ₹${i.price * i.quantity}`
        );
        const text = ['Your Zepto order', ...lines, `Total: ₹${total}`, '', `Pay here: ${link}`].join(
          '\n'
        );
        await safely('send whatsapp payment link', () => whatsapp.sendMessage(session.from, text));
      }
      if (hangup && session.callSid) {
        // Give the goodbye line time to actually play over the call before
        // Twilio tears the stream down.
        setTimeout(() => {
          hangup(session.callSid).catch((err) =>
            logger.warn({ err: err.message }, 'demo: hangup failed')
          );
        }, 8000).unref?.();
      }
      return `Sending your payment link now on WhatsApp... Done! Thank you, Ashwin. Have a great day!`;
    },
  ];

  const FALLBACK_REPLY = "Thanks again — have a great day!";

  return {
    /** First line the caller hears, before any step advances. */
    greeting: "Hey, what's your name?",

    /** Matches the `deps.handleTurn` contract media-stream.js expects. */
    async handleTurn({ session }) {
      const index = step;
      step += 1;
      const action = STEPS[index];
      if (!action) {
        if (hangup && session.callSid) {
          setTimeout(() => {
            hangup(session.callSid).catch(() => {});
          }, 5000).unref?.();
        }
        return FALLBACK_REPLY;
      }
      return action({ session });
    },
  };
}
