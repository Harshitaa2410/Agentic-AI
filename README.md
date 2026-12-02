# Opportunity Radar

Opportunity Radar helps Indian college students discover **currently open** internships, hackathons, competitions, scholarships, fellowships, and open-source programs matched to their profile using live web data.

It combines:
- **TinyFish Search & Fetch APIs** to search across 20 trusted Indian & global student portals (plus open web) and extract clean live page text.
- **Google Gemini (`@google/genai`)** with structured JSON output to understand student profiles, triage promising URLs, extract active opportunities, and score profile fit.
- **Server-Sent Events (SSE)** in Next.js App Router (`POST /api/radar`) to stream live pipeline progress to the UI.

## Setup (4 Steps)

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Add your API keys to `.env.local`**
   Copy `.env.example` to `.env.local` and fill in your keys:
   ```bash
   cp .env.example .env.local
   ```
   ```env
   TINYFISH_API_KEY=your_tinyfish_api_key_here
   GEMINI_API_KEY=your_gemini_api_key_here
   GEMINI_MODEL=gemini-2.5-flash
   ```

3. **Test all 20 trusted sources**
   ```bash
   npm run test:sources
   ```
   This fetches all 20 source URLs via TinyFish Fetch and prints a table showing status (`ok`, `thin`, `failed`), character count, and a 120-character text preview.

4. **Start the development server**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000) in your browser.

## Adding or Removing Sources

All 20 trusted portals live in [`config/sources.ts`](config/sources.ts). Each entry has:
```ts
{
  name: "Devfolio",
  url: "https://devfolio.co/hackathons",
  domain: "devfolio.co",
  category: "Hackathons", // Internships | Hackathons | Competitions | Scholarships | Fellowships | Open Source
  jsHeavy: false,
}
```
Add, edit, or remove entries in `TRUSTED_SOURCES`—both the search/fetch pipeline and the UI Sources panel update automatically.

> **Note on `jsHeavy` sources:** Portals marked `jsHeavy: true` (such as Hack2skill, DoraHacks, Unstop, Kaggle, and Buddy4Study) rely heavily on client-side JavaScript rendering and may return thin text (`< 500` chars) with TinyFish Fetch. These sources are prime candidates for the **TinyFish Agent API** in a future version.
