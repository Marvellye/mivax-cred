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
| `DELETE` | `/login` | Delete a local session file for privacy. Send `{ "sessionId": "..." }` in the body (or `?sessionId=...`). Also accepts `POST /login` with `{ "sessionId": "..." }` or `{ "action": "delete", "sessionId": "..." }`. |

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
