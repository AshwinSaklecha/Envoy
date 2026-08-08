# Envoy — The Voice-First Infrastructure Layer

> **Built for Push to Prod: Building at the Frontier (Aug 8, 2026)**

**Envoy** is a voice-first AI concierge. You call it, tell it what you need, and it uses Claude and MCP tools (browser automation, outbound calling, WhatsApp vision, memory) to act in the real world on your behalf. 

This is the dial-tone for the digital economy—designed for the 400M+ Indians who are digitally excluded (elderly, visually impaired, non-tech-savvy) but know how to make a phone call.

---

## The Architecture

The system relies on the following components:

### Core Infrastructure

| File | What it does |
|------|-------------|
| `src/voice/media-stream.js` | Twilio WebSocket ↔ STT/TTS ↔ Claude orchestration (with Outbound Context Routing) |
| `src/voice/session.js` | Voice session state machine (idle→listening→thinking→speaking) |
| `src/voice/transcript.js` | STT transcript filtering, language pinning |
| `src/maya/` & `src/sarvam/` | Dynamic Voice Engine (Maya Research drop-in replacement or Sarvam fallback) |
| `src/orchestrator/claude.js` | Claude Messages API + MCP tool execution loop |
| `src/app.js` & `server.js` | Express HTTP routes (webhooks) + WebSocket server |
| `src/db/index.js` | SQLite DB (generic profiles, action logs, audit trail) |
| `src/db/crypto.js` | Generic field encryption |
| `src/whatsapp/vision.js` | Claude vision for generic document reading |
| `src/portal/webcmd.js` | `webcmd` CLI wrapper for site adapters |
| `src/notify/outbound.js` | Twilio outbound call initiation |
| `src/receipt/whatsapp.js` | WhatsApp receipt sender |

---

## The Core Flow

```text
┌─────────────────────────────────────────────────────────┐
│                    USER                                  │
│         (phone call / WhatsApp message)                  │
└─────────┬───────────────────────────────┬───────────────┘
          │ Voice (Twilio)                │ WhatsApp
          ▼                               ▼
┌─────────────────────┐     ┌─────────────────────────┐
│  Voice Engine       │     │  WhatsApp Media Store    │
│  (Maya or Sarvam)   │     │  + Claude Vision         │
└─────────┬───────────┘     └──────────┬──────────────┘
          │                            │
          ▼                            ▼
┌──────────────────────────────────────────────────────┐
│              Claude Orchestrator                      │
│     (System prompt + MCP tool loop)                   │
│                                                       │
│  Receives: user speech (text) + session context       │
│  Decides: which MCP tools to call                     │
│  Returns: response text → TTS → user hears it         │
└──────┬───────┬────────┬────────┬────────┬────────────┘
       │       │        │        │        │
       ▼       ▼        ▼        ▼        ▼
   ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐
   │Memory│ │Browse│ │WhatsA│ │ Call │ │Consen│
   │      │ │  r   │ │  pp  │ │ User │ │  t   │
   └──────┘ └──────┘ └──────┘ └──────┘ └──────┘
```

### MCP Tools Available to the Agent

**Memory & Logging:**
- `get_profile` — Load caller profile by phone (name, language, preferences, past actions).
- `upsert_profile` — Save/update caller info.
- `log_action` — Record a completed action (generic: any action type).

**Consent:**
- `record_consent` — Record explicit verbal consent before any submit/purchase/booking.

**Browser Automation (`webcmd`):**
- `webcmd_site` — Execute structured, high-reliability commands against supported sites (Zepto, Blinkit, etc.).
- `webcmd_site_help` — Discover what commands a specific site adapter supports.
- `webcmd_screenshot` — Capture a screenshot of the current browser state.

**WhatsApp & Media:**
- `fetch_latest_media` — Get latest media the caller sent on WhatsApp.
- `extract_document_fields` — Use Claude vision to read a document/image.
- `send_whatsapp_message` — Send payment links or URLs to the caller.
- `send_whatsapp_media` — Send screenshots directly to the caller via Twilio WhatsApp.

**Outbound:**
- `call_number` — Initiate an outbound voice agent call to *any* phone number. The agent receives the explicit *reason* for the call via Twilio `customParameters`.

---

## DB Schema 

```sql
-- Profiles: who the caller is
CREATE TABLE IF NOT EXISTS profiles (
  phone TEXT PRIMARY KEY,
  name TEXT,
  address TEXT,
  encrypted_data TEXT,  -- any sensitive field 
  language TEXT DEFAULT 'en-IN',
  extra TEXT,           -- JSON blob for arbitrary preferences
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

-- Action log: what the agent has done
CREATE TABLE IF NOT EXISTS actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  type TEXT NOT NULL,       -- e.g. 'booking', 'purchase', 'search'
  summary TEXT,
  reference_no TEXT,        -- any external reference
  details TEXT,             -- JSON blob
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (phone) REFERENCES profiles(phone)
);

-- Audit trail: every tool call, consent, error
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT,
  session_id TEXT,
  event TEXT NOT NULL,
  detail TEXT,              -- JSON
  created_at TEXT DEFAULT (datetime('now'))
);
```

---

## Demo Instructions

To run the live demo on stage:

1. **Pre-authenticate Webcmd:** If demoing an e-commerce site, run `webcmd <site> login` in your terminal beforehand to establish session cookies.
2. **Daemonize Webcmd:** Run `webcmd daemon restart` before the demo to keep the browser warm and drastically reduce latency during the call.
3. **Environment Variables:** Ensure all API keys (Twilio, Sarvam/Maya, Anthropic) and the `PUBLIC_WEBHOOK_URL` are correctly set in the `.env` file.
