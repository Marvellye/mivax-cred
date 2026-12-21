# 🚀 MivaX: The Open Source Miva Student API 🎓

[![License: MIT](https://img.shields.io/badge/License-MIT-red.svg)](https://opensource.org/licenses/MIT)
[![Node.js Version](https://img.shields.io/badge/node-%3E%3D18.x-blue.svg)](https://nodejs.org/)
[![Status: Open Source](https://img.shields.io/badge/Status-Open%20Source-green.svg)](#contributing-is-power-)
[![Built For: Students](https://img.shields.io/badge/Built%20For-Students-orange.svg)](#)

**MivaX** is a powerful, student-built backend infrastructure designed for the **Miva Open University** community. It bridges the gap between the **LMS (Moodle)** and the **SIS (Student Information System)**, providing a unified, high-performance API for building the next generation of campus tools.

---

## 🏗️ Hybrid Architecture

We combine two worlds to give you the best performance:

- 🏎️ **Light Layer (Axios + Cheerio):** 95% of data routes. Pure HTTP fetching and lightning-fast HTML parsing.
- 🔐 **Login:** Plain HTTP login replays the SIS → CAS → LMS redirects (about 2–3s) and captures the session state without starting a browser. A persistent Playwright Chromium instance is kept only as a fallback if the CAS bridge changes.

> **Result:** Sub-second response times for courses, grades, and profiles after the initial login!

---

## 🚦 Quick Start

### 1. ⚙️ Setup Environment
```bash
# Clone the vision
git clone https://github.com/Marvellye/mivax-cred.git
cd mivax-cred

# Install components
npm install

# Optional: browser engine for the login fallback
npx playwright install chromium
```

### 2. ⚡ Launch Server
```bash
node index.js
```
_MivaX will be live at `http://localhost:3000`_ 🚀

---

## 📬 Testing with Postman

We want you to start building **immediately**. We've included a professional Postman collection in the root:

1. 📥 Import `MivaX.postman_collection.json` into Postman.
2. 🔑 Set your `email` and `password` in the **Variables** tab.
3. 🏃‍♂️ Run the **Login** request.
4. 🪄 All other routes will automatically use the generated `sessionId`!

---

## 🛠️ API Reference

### 🔐 1. Authentication
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/login` | Securely exchange credentials for a session UUID. Replays the CAS redirects over plain HTTP; falls back to a persistent Chromium instance if needed. |
| `GET` | `/connect` | **App Connect page.** Install steps for the one-click browser extension, plus a bookmarklet and a manual paste box as fallbacks. Turns an already-logged-in Miva SIS browser session into a MivaX `sessionId`. No password is ever entered or stored. |
| `GET` | `/connect/cas` | CAS redirect target for the one-click flow. Exchanges the single-use ticket for SIS tokens via `https://sis.miva.university/cas/getJWT`, creates a session, redirects to `/connect?session=<id>`. |
| `GET` | `/connect/mivax-connect.js` | Drop-in browser SDK. `<script src=".../connect/mivax-connect.js">` then `await MivaXConnect.connect()` → resolves with a `sessionId` (opens the one-click popup). |
| `GET` | `/connect/config` | Returns `{ allowedOrigins }` from `CONNECT_ALLOWED_ORIGINS`; used by the connect page to decide where it may post a session. |
| `GET` | `/connect/extension.zip` | Download the **MivaX Connect** browser extension (source in `extension/`, packaged on the fly by `src/utils/zip.js`). |
| `POST` | `/connect` | Create a session from the SIS tokens a student already has (`localStorage["auth-storage"]` on `sis.miva.university`). Body: `{ "authStorage": "<raw value>" }` or `{ "access_token": "...", "refresh_token": "..." }`. Returns `{ sessionId }`. |
| `POST` | `/connect/refresh/:sessionId` | Force-refresh a connected session: renews the SIS access token from its refresh token and re-mints the Moodle session cookies. |
| `DELETE` | `/login` | Delete a local session file for privacy. Send `{ "sessionId": "..." }` in the body (or `?sessionId=...`). Also accepts `POST /login` with `{ "sessionId": "..." }` or `{ "action": "delete", "sessionId": "..." }`. |

#### App Connect (no password)

**One-click flow (no install, any browser including mobile):** the `/connect` page has a single "Connect with Miva SIS" button that opens
`https://sis.miva.university/cas/login?service=<encoded service>` where the service is
`https://lms.miva.university@<api-host>/connect/cas`. The SIS CAS login page (a Next.js app) reads the student's
existing `auth-storage` tokens, calls `POST /cas/generateServiceTicket`, and redirects the browser to
`<service>?ticket=ST-...`. The browser actually lands on our `/connect/cas` because the userinfo part
(`lms.miva.university@`) is ignored by browsers; Miva's CAS allowlist only checks the URL prefix, so it accepts the
spoofed service (verified: any string starting with a registered `service_url` gets a ticket). `/connect/cas` then
calls `GET https://sis.miva.university/cas/getJWT?ticket=...&service=<same string>` (single-use ticket, exact service
match required), gets a full `access_token` + `refresh_token` pair, and creates a normal MivaX session. It redirects to
`/connect?session=<id>`, which displays the session, writes `localStorage.mivax_session`, posts `MIVAX_SESSION`, and
cleans the URL. If the student is not signed in, the SIS CAS page shows its own login form first; the password is only
ever typed on Miva's page. If Miva tightens the allowlist or removes `getJWT`, fall back to the extension/bookmarklet.

> Fragility note: this depends on two Miva-side behaviours: prefix-based CAS service matching (the `user@host` trick)
> and the `/cas/getJWT` ticket-to-token exchange. Both were confirmed live; re-check with `GET /connect/cas?ticket=ST-x`
> if the one-click button starts failing.

#### Front-end integration

Any browser app can replace its `POST /login` form with one call:

```html
<script src="https://mivax.marvelly.com.ng/connect/mivax-connect.js"></script>
<script>
  const sessionId = await MivaXConnect.connect();
  // use sessionId exactly like the one returned by POST /login:
  // fetch(`https://mivax.marvelly.com.ng/user/${sessionId}`)
</script>
```

Or without the SDK, open the popup yourself and listen:

```js
const popup = window.open(`https://mivax.marvelly.com.ng/connect?origin=${encodeURIComponent(location.origin)}&autostart=1`, 'mivax-connect', 'width=520,height=680');
window.addEventListener('message', e => {
  if (e.origin !== 'https://mivax.marvelly.com.ng') return;
  if (e.data?.type === 'MIVAX_SESSION') { /* e.data.sessionId */ }
  if (e.data?.type === 'MIVAX_CONNECT_ERROR') { /* e.data.error */ }
});
```

- **Origin allowlist:** the API only posts a `sessionId` to app origins listed in `CONNECT_ALLOWED_ORIGINS` (comma-separated env var, e.g. `https://app.example.com,https://beta.example.com`). Apps served from the same origin as the API (`mivax.marvelly.com.ng`) need no entry.
- **What happens:** popup opens `/connect?origin=<app>&autostart=1`, jumps to the SIS CAS login (one click if the student is signed in, otherwise Miva's own login form), returns to `/connect?session=<id>`, posts `{ type: 'MIVAX_SESSION', sessionId }` to the opener, and the SDK closes the popup and resolves. Failures post `{ type: 'MIVAX_CONNECT_ERROR', error }`.
- **Reusing the session:** store the `sessionId` (localStorage) and pass it in the path as usual. Connected sessions self-renew. If a call answers `401` with `{ "error": "Session expired", "reconnect": true }`, call `MivaXConnect.connect()` again; `DELETE /login?sessionId=...` forgets a session.
- **Same-origin apps:** the `/connect` page also writes `localStorage.mivax_session` and posts a `MIVAX_SESSION` window message on `mivax.marvelly.com.ng`, so a same-origin front-end can just link to `/connect` (no popup code needed).
- **Mobile / no popups (same-tab flow):** popups and `window.opener` are unreliable on mobile browsers and webviews. Use `MivaXConnect.redirect()` instead: it sends the tab through the SIS login and returns to your page with `#mivax_session=<id>` in the URL fragment (fragments are never sent to a server).

  ```js
  // On app load
  const fromUrl = MivaXConnect.sessionFromUrl();          // reads + cleans the fragment
  let sid = fromUrl || localStorage.getItem('mivax_sid');
  if (!sid) {
    MivaXConnect.redirect({ returnTo: location.href });   // goes to SIS, comes back here
  } else {
    localStorage.setItem('mivax_sid', sid);
    // use sid as usual
  }
  ```

  `returnTo` must be on the API origin or an origin in `CONNECT_ALLOWED_ORIGINS`; the connect page stores it only in the tab's `sessionStorage` across the SIS round trip. The plain `/connect` page itself also works on phones: the one-click button navigates the same tab, with no popup involved. Only the extension (Chrome/Edge desktop) and the console-paste fallback (needs DevTools) are desktop-only.
- **Non-browser clients** (CLIs, bots, servers) cannot do the CAS redirect; keep using `POST /login` with credentials.

**Fallbacks: token import (bookmarklet / paste / extension).**

Some students will not hand their password to a third-party API. `/connect` avoids that:

1. The student logs in normally at `sis.miva.university`.
2. They open `/connect` on MivaX and either drag the **Connect MivaX** bookmarklet to their bookmarks bar (then click it on the SIS tab) or copy `localStorage.getItem('auth-storage')` from the SIS tab console and paste it.
3. MivaX validates the tokens, refreshes the 24h access token from the 30-day refresh token if needed, drives the CAS bridge to mint a fresh Moodle session, and returns a normal `sessionId` that works with every route.

Connected sessions are refreshed transparently before each request (access token when under 5 minutes of life remain; Moodle cookies re-minted after 45 minutes, or on demand via `/connect/refresh/:sessionId`), so a connection normally lasts as long as the SIS refresh token (~30 days). A 401 from a connected session returns `{ "error": "Session expired", "reconnect": true }` and keeps the session file instead of deleting it.

> The bookmarklet only reads `auth-storage` (the SIS JWT pair). The Moodle cookies are `HttpOnly` and are never read from the browser; MivaX mints its own via the CAS bridge.

> Why the extension exists too: the one-click CAS redirect depends on Miva's prefix allowlist and `getJWT` staying as they are. The extension (`extension/`, served at `/connect/extension.zip`) reads `auth-storage` / `v2-auth-storage` from the SIS tab, auto-posts to `/connect`, mirrors the session into `localStorage.mivax_session` + `MIVAX_SESSION` on `mivax.marvelly.com.ng`, and works even if the CAS route breaks. It is now optional, not required.

### 👨‍🎓 2. Student (SIS) Data
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/user/:sessionId` | Full profile, biography & contact info. |
| `GET` | `/student/academic-summary/:sessionId` | **CGPA**, Degree Class, and Credits summary. |
| `GET` | `/student/transcript/:sessionId` | **Full Transcript** (100L - 400L) in one request. |
| `GET` | `/student/current-courses/:sessionId` | Only currently active semester courses. |
| `GET` | `/payment-records/:sessionId` | Full financial transaction history. |
| `GET` | `/notifications/:sessionId` | Real-time university notifications. |

### 📚 3. LMS (Course) Data
| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/courses/:sessionId` | Dashboard course list. Each course carries `progressPercent` (0-100, `null` when tracking is off), a parsed `activity` block (`{completed,total,percent,label}`) and `lastAccess` (unix ts, `null` if never opened). The last-access lookup runs in parallel; pass `?lastAccess=false` to skip it. |
| `GET` | `/completion/:sessionId` | Lightweight completion view: only `{ id, shortname, progressPercent, hasProgress, activity: { completed, total, percent } }` per course. Skips images, instructors, summaries and the last-access lookup. |
| `GET` | `/course/:id/:sessionId` | Course structure (sections, modules, files). |
| `GET` | `/mod/:type/:id/:sessionId` | Content details (Video URLs, HTML, Quizzes). |
| `GET` | `/img/:base64url/:sessionId` | Authenticated proxy for LMS images. |

### 🎬 4. Vimeo Media (Transcript & Metadata)
Course modules often embed Vimeo videos. These public, unauthenticated endpoints extract
thumbnail, stream manifests, and **auto-generated captions/transcript** — no `sessionId` required.

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/vimeo/:videoId/meta` | Title, duration, thumbnail, HLS + DASH URLs, captions[]. |
| `GET` | `/vimeo/:videoId/transcript` | Parsed WebVTT → `{ cues:[{t,text}], full, language }`. |

> **Note:** Vimeo signs its CDN/caption URLs and rotates them (~1h expiry). Use them
> immediately; the API returns them as-is and does **not** persist them.

The `vimeo` block is also auto-attached to module responses when a LMS module embeds a
Vimeo iframe:
```json
{
  "id": "16428",
  "title": "Lecture 2",
  "vimeo": [
    { "id": "1145740240", "title": "SEN 410_Y4_02_02", "duration": 483,
      "thumbnail": "https://i.vimeocdn.com/...", "hls": "https://vod-adaptive-ak.../playlist.m3u8",
      "hasCaptions": true, "captions": [{ "lang": "en-x-autogen", "url": "https://captions.vimeo.com/..." }] }
  ]
}
```

### 🎁 5. Year in Review (Wrapped)

One call, one JSON object: everything a "year in review" screen needs, pre-aggregated and
year-scoped so clients do not re-implement the calendar maths.

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/wrapped/:sessionId?year=2026` | Wrapped-style year summary. `year` defaults to the current year. Add `lms=false` to skip the Moodle crawl. |

```json
{
  "year": 2026,
  "student": {
    "name": "Ada Obi", "matric_no": "2023/B/SENG/0000", "programme": "BSc. Software Engineering",
    "faculty": "School of Computing", "level": "400_LEVEL", "cohort": "January 2024 Cohort",
    "photo": "https://miva-sis-bucket.s3...jpeg", "date_of_birth": "2006-06-29"
  },
  "academics": {
    "cgpa": 4.8, "degree": "First class",
    "cgpa_start_of_year": 4.87, "cgpa_end_of_year": 4.8,
    "ytd": { "courses": 15, "graded_courses": 15, "units": 35,
             "grade_points": 159, "a_count": 10, "average_score": 74.07 },
    "semesters": [{ "name": "Jan 2024 Cohort 400L Semester 1", "level": "400_LEVEL",
                    "gpa": 4.29, "status": "COMPLETED", "start": "...", "end": "...", "courses": 7 }],
    "carryover_semesters": [],
    "top_courses": [{ "code": "MIVA-SEN 402", "name": "Ethics and Legal Issues...",
                      "score": 94, "symbol": "A", "unit": 3, "result": "Distinction" }],
    "hardest_course": { "code": "MIVA-SEN 403", "name": "...", "score": 54, "unit": 2 },
    "units_completed_total": 135, "units_required": 291, "units_remaining": 156,
    "personality": { "archetype": "The Closer", "reason": "...", "traits": ["..."] }
  },
  "money": { "currency": "NGN", "total": 250000, "count": 2, "owed": 0,
             "installments": [{ "name": "Installment 1", "amount": 125000, "date": "...", "method": "online" }],
             "lifetime_paid": 1000000, "lifetime_count": 7 },
  "notifications": { "total": 9, "unread": 5 },
  "lms": { "enrolled": 48, "touched": 22,
           "activities_completed": 411, "activities_total": 4979,
           "year_courses": 7, "year_activities_completed": 38, "year_activities_total": 656,
           "courses": [{ "id": 648, "code": "CSC 401", "progressPercent": 1,
                         "activity": { "completed": 2, "total": 110, "percent": 2, "label": "2 out of 110 activities completed" },
                         "lastAccess": 1797195131 }] },
  "generated_at": "2026-12-13T21:00:00.000Z"
}
```

**How `year` is applied.** A semester counts when it starts in the target year, or spends
more than half of its run inside it, so a term running Sep 2025 to Jan 2026 does not leak
into 2026. Payments and notifications are filtered on their own timestamps.
`cgpa_start_of_year` is replayed from the transcript rather than stored, and matches
`summary.overall_cgpa` when run over the full history.

**Notes for integrators.**

- `personality` is a deterministic classification (grade mix, GPA spread, subject families),
  not a measurement. Safe to display, safe to explain.
- `lms.year_activities_*` is completion tracking, **not** time spent. Moodle's logstore is
  not reachable from a student session, so watch time, study hours and login streaks cannot
  be produced by this API. Label any UI accordingly.
- `null` progress means the course has completion tracking switched off, which is common on
  older intakes. Do not read it as zero.
- Old cohorts often read `0 of N activities`, because tracking was off when they ran. Trust
  LMS numbers for current and recent semesters only.
- The LMS crawl adds roughly 5-10s. Pass `lms=false` when you want SIS-only speed.

---

## 🤝 Contributing is Power! 🌟

**MivaX belongs to you.** We believe student-led innovation is the fastest way to improve our university experience.

- 🐛 **Found a bug?** Open an Issue.
- ✨ **Have an idea for a route?** Fork and PR.
- 🛠️ **Want to help?** Check our open issues!

Whether you're a Software Engineering student or just curious about APIs, your contribution matters. Let's build something amazing for Miva together!

---

## 📁 Repository Structure

| Layer | Component | Role |
| :--- | :--- | :--- |
| 🛣️ **Route** | `src/routes/` | Express route definitions |
| 🎮 **Controller** | `src/controllers/` | Request logic & formatters |
| ⚙️ **Service** | `src/services/` | Scraping, Parsing & Session Magic |
| 📂 **Storage** | `sessions/` | Encrypted local session persistence |

---

## ⚠️ Disclaimer

**MivaX is for educational purposes only.** It is intended as a tool for student developers to learn about API architecture, web scraping, and modular backend design. Please use this tool responsibly and in accordance with Miva Open University's policies regarding data access and privacy.

---

## 📜 License & Ethics

Released under the **MIT License**.
_Built with ❤️ for the Miva Student Developer Community. For students, by students._
