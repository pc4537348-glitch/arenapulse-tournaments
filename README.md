# ArenaPulse — Cloudflare + PWABuilder Gaming Tournament Platform

Complete full-stack starter for **Free Fire, BGMI & CODM** tournaments with:
- **₹0 Welcome Match** for new players (locked via Phone + Device Fingerprint + In-Game UID)
- **Paid Rounds** with atomic slot reservation via **Cloudflare Durable Objects**
- **Commission Engine** that automatically deducts your platform fee from the prize pool before crediting the winner's withdrawable balance
- **PWABuilder-Ready** `manifest.json`, `sw.js`, `192x192` & `512x512` icons, and `.well-known/assetlinks.json`

## Step 1: Deploy to Cloudflare

1. Unzip this folder and open a terminal inside it:
   ```bash
   npm install
   npx wrangler login
   ```
2. Create the D1 database:
   ```bash
   npx wrangler d1 create arenapulse-db
   ```
   Copy the `database_id` from the terminal output and paste it into `wrangler.toml`.
3. Initialize tables and sample tournaments:
   ```bash
   npm run db:init
   npm run db:seed
   ```
4. Deploy to Cloudflare (serves both the PWA frontend & Worker APIs on one URL):
   ```bash
   npm run deploy
   ```
   You will get a live HTTPS URL like `https://arenapulse-tournaments.<your-subdomain>.workers.dev`.

## Step 2: Package Android APK via PWABuilder

1. Go to **https://www.pwabuilder.com/** and paste your Cloudflare `workers.dev` URL.
2. Click **Package for Stores** → **Android** → **Generate Package**.
3. Download the ZIP from PWABuilder (contains your signed `.apk` / `.aab` + SHA-256 fingerprint).
4. Paste the SHA-256 fingerprint into `public/.well-known/assetlinks.json` and run `npm run deploy` again so Android TWA & UPI deep links verify cleanly.
