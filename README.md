# Heurist Decode

> Transcribe and summarize **X (Twitter) Spaces & Videos** — powered by **Deepgram** for speech-to-text, **Gemini 2.5 Flash** for AI summarization, and **Cloudflare R2** for storage — now discoverable & payable through **Coinbase x402 Bazaar**.

## ✨ Overview

**Heurist Decode** turns any Twitter Space or Video into structured, searchable knowledge.

- **Transcription:** Deepgram Nova-2 model with smart formatting and word-level timestamps  
- **Summarization:** Google Gemini 2.5 Flash for concise, structured summaries  
- **Storage:** Cloudflare R2 (`space-transcribe`) with public URLs at `https://transcribe.heurist.xyz`  
- **Payments:** Coinbase **x402** (“402 Payment Required”) flow — monetized APIs, gasless USDC on Base  
- **Discovery:** Auto-indexed in **x402 Bazaar**, the machine-readable directory of payable APIs  

## 🧩 Architecture
User → x402-secured /v1/decode API

↓

Deepgram Nova-2 → Transcript JSON

↓

Gemini 2.5 Flash → AI Summary

↓

Cloudflare R2 → transcript + captions + summary

↓

JSON result + public URLs

---

## 🚀 Quick Start

### 1. Clone & install

```bash
git clone https://github.com/heurist-labs/heurist-decode.git
cd heurist-decode
npm install
```

### 2. Environment variables (.env)

```bash
# --- Core ---
PORT=4021

# --- Deepgram ---
DEEPGRAM_API_KEY=dg_xxx

# --- Google Gemini ---
GOOGLE_API_KEY=your_gemini_api_key

# --- Cloudflare R2 ---
R2_ACCOUNT_ID=...
R2_ACCESS_KEY_ID=...
R2_SECRET_ACCESS_KEY=...
R2_BUCKET=space-transcribe
R2_PUBLIC_BASE=https://transcribe.heurist.xyz

# --- x402 / Payments ---
PAY_TO_ADDRESS=0xYourReceivingAddress
X402_NETWORK=base-sepolia       # base-sepolia (test) | base (prod)
X402_PRICE=$0.10

# --- Optional: Coinbase CDP facilitator for production ---
CDP_API_KEY_ID=...
CDP_API_KEY_SECRET=...
```

### 3. Run locally
```bash
npm run dev
# or
npx tsx src/server.ts
```

## API Reference

### POST /v1/decode

Protected by x402 — callers must complete the 402 payment flow.

Request body
```json
{
  "source": "x_video | x_space | audio_url",
  "url": "https://x.com/i/status/...",
  "captionFormats": ["json", "srt", "vtt"],
  "diarize": true,
  "redact": "pii | numbers | pci",
  "webhookUrl": "https://yourapp.com/hooks"
}
```

Response (200)

```json
{
  "job_id": "hd_...",
  "status": "completed",
  "result": {
    "video_info": {
      "title": "...",
      "uploader": "...",
      "duration": 169.55,
      "url": "https://x.com/i/status/...",
      "original_url": "https://x.com/i/status/..."
    },
    "transcript": "...",
    "ai_summary": "...",
    "captionDataUrl": "https://transcribe.heurist.xyz/.../captions.json",
    "ai_summary_metadata": {
      "generated_at": "ISO",
      "model": "gemini-2.5-flash"
    }
  }
}
```

When called without payment, the API returns HTTP 402 with payment details (handled automatically by x402-compatible clients).

### Example Result
```json
{
  "video_info": {
    "title": "Spheron Network - 15 hours every day...",
    "uploader": "Spheron Network",
    "duration": 169.557,
    "url": "https://x.com/i/status/1950059383930703917"
  },
  "file_name": "twitter_video_1950059383930703917.mp3",
  "r2_key": "x-vid/twitter_video_1950059383930703917.mp3",
  "download_url": "https://transcribe.heurist.xyz/x-vid/twitter_video_1950059383930703917.mp3",
  "transcript": "...",
  "ai_summary": "...",
  "captionDataUrl": "https://transcribe.heurist.xyz/captionData/x-vid/twitter_video_1950059383930703917.json",
  "ai_summary_metadata": {
    "generated_at": "2025-10-06T11:54:06.492Z",
    "model": "gemini-2.5-flash"
  }
}
```
---
## References
- Coinbase x402 Docs → https://docs.cdp.coinbase.com/x402
- Bazaar Discovery API → https://api.cdp.coinbase.com/platform/v2/x402/discovery/resources
- Deepgram API → https://developers.deepgram.com/reference/api
