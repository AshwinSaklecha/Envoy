# Push to Prod: Demo Video Script & Presentation Prompt

---

## Part 1: Demo Video Script (2–3 minutes)

### How to Shoot It
- **Split screen setup:** Your phone on the left (or in your hand on camera), your laptop screen on the right.
- **Screen record your laptop** (use OBS or just Windows Game Bar `Win+G`).
- **Record your phone audio** (put the call on speaker so the mic catches it).
- **Edit them together** side by side. This way judges SEE the browser moving while they HEAR you talking to the AI. This is the "wow" moment.

---

### The Script (Read this naturally, don't memorize word-for-word)

**[0:00 – 0:20] THE HOOK (Problem)**

> *[You, on camera or voiceover, looking at the camera]*
>
> "400 million people in India have smartphones. But having a phone doesn't mean you can use Zepto, or BookMyShow, or fill a government form online.
>
> My grandmother has a phone. She can call and use WhatsApp. But ask her to order groceries on Zepto? She can't. The checkout flow, the OTP, the cart — it's too complex.
>
> This is the UI Literacy Gap. And we built Envoy to fix it."

**[0:20 – 0:30] THE SOLUTION (One-liner)**

> *[Show the Envoy architecture diagram briefly]*
>
> "Envoy is a voice-first AI concierge. You just call a phone number. Claude does the thinking. Maya Research does the voice. And the AI does everything on the web for you."

**[0:30 – 1:30] LIVE DEMO 1: Grocery Ordering on Zepto**

> *[Split screen: phone on left, laptop browser on right]*
>
> *[Dial the Twilio number. Put on speaker.]*
>
> **AI:** "Namaste, main Envoy hoon. Boliye, main aapki kya madad kar sakta hoon?"
>
> **You:** "Mujhe Zepto se ek packet Lays chips order karna hai."
>
> *[Judges watch the laptop: browser opens Zepto, searches "Lays", adds to cart]*
>
> **AI:** "Maine Lays Classic Salted mil gaya. Cart mein add kar diya hai. Kya aap checkout karna chahte hain?"
>
> **You:** "Haan, checkout karo. Aur payment link mere WhatsApp pe bhej do."
>
> **AI:** "Thik hai. Main pehle aapki consent lena chahunga. Kya main order place kar dun?"
>
> **You:** "Haan, kar do."
>
> *[Show WhatsApp notification arriving with the payment link]*
>
> "That's it. She never touched a screen. She just called and talked."

**[1:30 – 2:15] LIVE DEMO 2: Screenshot + Outbound Call**

> *[Stay on the same call or start a new one]*
>
> **You:** "BookMyShow pe Deadpool ke tickets dikhao. Aur theater ka screenshot bhejo WhatsApp pe."
>
> *[Browser navigates to BookMyShow. AI takes screenshot. WhatsApp notification pops up with the seat map image.]*
>
> **You:** "E6 aur E7 select karo."
>
> *[Browser selects seats]*
>
> **You:** "Aur mere bete Ashwin ko call karke bolo ki tickets book ho gaye hain."
>
> *[A SECOND phone rings on stage. The AI introduces itself and delivers the message.]*
>
> "Claude decided which tools to use. Maya handled the voice. The user never saw a screen."

**[2:15 – 2:45] THE CLOSE (Why it matters)**

> *[Back to you on camera]*
>
> "Envoy is not a chatbot. It's an accessibility layer over the entire digital economy.
>
> It uses Claude for reasoning and tool chaining. Maya Research for real-time voice. Twilio for telephony. And webcmd for browser automation.
>
> 30 million visually impaired Indians. Hundreds of millions of elderly. They all know how to make a phone call.
>
> We just gave that phone call superpowers. Thank you."

---

## Part 2: Gamma Presentation Prompt

**Use 7 slides.** That's the sweet spot — enough to tell the story, short enough to not bore judges.

### Paste this prompt into Gamma:

```
Create a modern, dark-themed startup pitch deck (7 slides) for a hackathon project called "Envoy" — a voice-first AI concierge for digital inclusion.

Slide 1 — Title Slide:
"Envoy: Voice as the Universal UI"
Subtitle: "An AI concierge that gives 400M+ digitally excluded Indians access to the modern economy — through a phone call."
Built at Push to Prod hackathon by Anthropic × Elevation Capital.

Slide 2 — The Problem:
Title: "The UI Literacy Gap"
India has massive smartphone penetration, but having a phone ≠ being digitally literate. Complex checkout flows, OTPs, and multi-step UIs on apps like Zepto, BookMyShow, and Google Forms lock out the elderly, visually impaired, and non-tech-savvy users. 30M+ visually impaired. 200M+ elderly. They can make a phone call. They cannot navigate a checkout screen.

Slide 3 — The Solution:
Title: "We gave the internet a Voice"
Envoy lets anyone call a phone number and delegate complex app workflows to an AI concierge. The AI can see (Claude Vision), think (Claude reasoning), click (browser automation), confirm (verbal consent), and send proof (WhatsApp screenshots & payment links). No app download needed. Works on any phone — smart or feature.

Slide 4 — How It Works (Architecture):
Title: "Under the Hood"
Show a simple flow diagram:
Phone Call → Maya Research STT (speech to text) → Claude Orchestrator (reasoning + MCP tools) → Browser Automation (webcmd) → Maya Research TTS (text to speech) → Phone Call.
Side channel: WhatsApp for screenshots, payment links, and document photos (Claude Vision).

Slide 5 — Live Demo Highlights:
Title: "What Envoy Can Do"
Four capabilities shown as cards:
1. Order groceries on Zepto/Blinkit via voice
2. Book movie tickets on BookMyShow with seat selection via WhatsApp screenshot
3. Fill Google Forms using Aadhaar photo sent on WhatsApp (Claude Vision reads it)
4. Make outbound calls to deliver messages on the user's behalf

Slide 6 — Tech Stack:
Title: "Built with Frontier Tech"
- Claude (Anthropic) — Reasoning, tool chaining, MCP, Vision
- Maya Research — Ultra-low-latency streaming STT/TTS for natural Hindi/English voice
- Twilio — Telephony (inbound/outbound calls) + WhatsApp messaging
- webcmd — Deterministic browser automation via site adapters
- Node.js + Express + SQLite

Slide 7 — Impact & Vision:
Title: "The Great Equalizer"
"Every complex app becomes a phone call away."
Digital inclusion for 400M+ Indians.
Potential scale: Partner with Zepto, BookMyShow, government portals to offer voice-first access as an accessibility layer.
End with: "We didn't build a better app. We made apps unnecessary."
```

---

## Quick Reference: What Judges Care About

| Criteria | How Envoy Hits It |
|----------|-------------------|
| **Innovation ("Audacious" factor)** | Replacing the screen entirely with voice. Not a chatbot — a full autonomous agent. |
| **Technical depth** | Claude MCP tool loop + Maya STT/TTS + Twilio telephony + browser automation + Vision. Real multi-agent chaining. |
| **Real-world impact** | 400M+ digitally excluded Indians. Elderly, visually impaired, feature phone users. |
| **Use of Claude** | Core orchestrator — every decision, every tool call, every document read goes through Claude. |
| **Working prototype** | 77/77 tests pass. Production resilience (timeouts, fillers, safe truncation, signature validation). |
