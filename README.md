# Central Links

**Central Links** is an open-source, self-hosted **Central Link Manager** built with plain **HTML**, **CSS**, **Vanilla JavaScript**, **JSON**, and a zero-dependency **Node.js** server (`server.mjs`).

Instead of locking your links behind a SaaS profile page or a traditional database, Central Links gives you a fast, flat, sharp-edged local dashboard where you organize unlimited dynamic categories and links, auto-save every edit straight to local JSON files on disk, and manually **Push to GitHub** whenever you are ready to publish. Each category generates its own independent JSON feed so any website, portfolio, app, or landing page can fetch only the links it needs directly from GitHub Raw URLs.

> *"made by faruk with hate got you man btw thank you soo much to use that"*

---

## Table of Contents

1. [What Is Central Links?](#what-is-central-links)
2. [Key Features](#key-features)
3. [Repository Structure](#repository-structure)
4. [Why a Local Node Server Is Included](#why-a-local-node-server-is-included)
5. [Installation & Quick Start](#installation--quick-start)
6. [Configuration & Environment Variables](#configuration--environment-variables)
7. [GitHub Authentication](#github-authentication)
8. [Local Auto-Save & Manual GitHub Publishing](#local-auto-save--manual-github-publishing)
9. [Dynamic Category & Link JSON Architecture](#dynamic-category--link-json-architecture)
10. [Logo Upload Workflow](#logo-upload-workflow)
11. [Consuming Category JSON Feeds on Any Website](#consuming-category-json-feeds-on-any-website)
12. [Server API Reference](#server-api-reference)
13. [Security Model & Reliability](#security-model--reliability)
14. [Running Tests](#running-tests)
15. [License](#license)

---

## What Is Central Links?

If you manage multiple websites, landing pages, or link walls, updating links one site at a time quickly gets repetitive. **Central Links** solves that by treating a GitHub repository as your single source of truth:

- **One visual dashboard** runs locally at `http://localhost:3000` (with zero npm dependencies).
- **Every category is dynamic**—nothing is hardcoded. Create `Social Media`, `Promotions`, `Sponsorships`, or 100 other categories from the UI without touching any JavaScript.
- **Every edit auto-saves locally** to `data/categories.json`, `data/categories/<slug>.json`, and `assets/logos/*` on disk immediately.
- **Publishing is manual and atomic**: clicking **Push to GitHub** validates all JSON, resolves uploaded logo URLs, detects concurrent commits, deletes obsolete category files, and commits everything to your repository in one Git Data API commit.
- **Every category gets its own independent JSON file**, so external websites fetch only the feed they care about—no bloated master download, no backend API server, and no database required for public distribution.

---

## Key Features

- **Unlimited Dynamic Categories**: Add, rename, search (`/` shortcut), open, copy feed URLs, and delete categories with confirmation dialogs.
- **Slug & File Lifecycle Management**: Automatically turns category names into clean URL-safe slugs (e.g., `Social Media` → `social-media`), handles duplicate slugs safely (`social-media-2`), renames category files, and cleans up deleted/obsolete `.json` files both locally and on GitHub.
- **Focused 3-Field Link Editor**: Every link contains only **Name**, **Logo URL or Logo Upload**, and **Destination URL**, plus an auto-generated unique `id`.
- **Reorder & Preview**: Reorder links via drag-and-drop (`::`) or **Up / Down** buttons, preview logos live, and open destination URLs in a new tab.
- **Logo Uploads Without Base64 Bloat**: Validates image extensions (`PNG`, `JPG`, `JPEG`, `WEBP`, `SVG`, `GIF`) and file size (`<= 2 MB`), saves binary assets to `assets/logos/`, and stores usable `raw.githubusercontent.com` URLs inside JSON.
- **Local Auto-Save + Manual Push**: Every change immediately writes to `data/` on disk (`SAVED LOCALLY` badge), while **Push to GitHub** runs only when you click it.
- **Zero-Dependency Runtime**: Uses only Node.js built-in modules (`node:http`, `node:crypto`, `node:fs`, `node:path`) and native browser ES modules.
- **Clean Sharp-Box UI**: Flat, shadow-free, `0px` sharp-corner interface with warm paper neutral tones, dark ink borders, yellow highlights, and electric-blue primary actions.

---

## Repository Structure

```text
central-links/
├── index.html                  # Main admin dashboard HTML
├── server.mjs                  # Zero-dependency Node.js server (static + local save + GitHub sync)
├── package.json                # Node scripts (start, test) with zero dependencies
├── .env.example                # Optional environment variable template
├── README.md                   # Project documentation
├── LICENSE                     # MIT License
│
├── assets/
│   ├── favicon.svg             # Sharp yellow CL square SVG favicon
│   ├── css/
│   │   └── styles.css          # Flat sharp-box stylesheet
│   ├── js/
│   │   ├── app.js              # State, local auto-save, modals, keyboard shortcuts, push flow
│   │   ├── ui.js               # Safe DOM rendering (textContent), cards, toasts
│   │   ├── api.js              # Fetch wrappers for local and GitHub server endpoints
│   │   └── validation.js       # Shared schema, slug, URL, and logo upload validators
│   └── logos/                  # Uploaded logo images committed to GitHub
│
├── data/
│   ├── categories.json         # Central category registry (starts empty)
│   └── categories/             # Independent per-category JSON feeds (<slug>.json)
│
├── lib/
│   ├── crypto.mjs              # AES-256-GCM cookie encryption & constant-time helpers
│   └── github-sync.mjs         # GitHub Git Data API atomic multi-file commit engine
│
└── tests/
    └── central-links.test.mjs  # Node built-in test suite (unit + integration)
```

---

## Why a Local Node Server Is Included

Opening `index.html` directly over a `file://` URL fails for two browser-security reasons:

1. **ES Module CORS Restrictions**: Modern browsers block `<script type="module" src="assets/js/app.js">` when loaded from `file://`.
2. **Secure GitHub Auth & OAuth Callbacks**: GitHub access tokens must never be embedded or stored in publicly readable frontend JavaScript, and GitHub OAuth requires an HTTP callback URL (`http://localhost:3000/api/auth/callback`).

Running `node server.mjs` solves both cleanly with zero external packages: it serves the static dashboard over HTTP, persists your local `data/` files on disk, and keeps your GitHub credentials encrypted inside HTTP-only cookies on the server.

---

## Installation & Quick Start

### Prerequisites

- **Node.js 18+** (`node -v`)
- A **GitHub repository** initialized with at least one commit on your target branch (e.g., `main`)

### Start Locally

```bash
git clone <your-repo-url>
cd central-links
node server.mjs
```

Open **http://localhost:3000** in your browser.

---

## Configuration & Environment Variables

Environment variables are optional for basic local PAT usage. If you want custom ports or GitHub OAuth, copy `.env.example` to `.env.local`:

```bash
cp .env.example .env.local
```

| Variable | Purpose | Default |
| --- | --- | --- |
| `PORT` | Local HTTP server port | `3000` |
| `APP_URL` | Public origin for GitHub OAuth redirects | `http://localhost:3000` |
| `SESSION_SECRET` | 16+ char secret for AES-256-GCM session cookies | Ephemeral random secret per run |
| `GITHUB_CLIENT_ID` | GitHub OAuth App Client ID (optional) | Empty |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App Client Secret (optional) | Empty |
| `ALLOWED_GITHUB_USERS` | Comma-separated GitHub usernames permitted to sign in | All authenticated users with repo push access |

---

## GitHub Authentication

Open **Settings** in the top bar to connect your GitHub account using either method:

1. **Server-Side Personal Access Token (Fastest Local Setup)**
   - Generate a GitHub Personal Access Token (fine-grained token with **Contents: Read and write** on your target repo, or classic `repo` scope).
   - Paste it into **Server-Side Token Auth** and click **Connect**.
   - `server.mjs` verifies the user via `GET https://api.github.com/user` and stores the token exclusively inside an AES-256-GCM encrypted `HttpOnly` cookie (`cl_session`). It is never written to `localStorage` or frontend JS.

2. **GitHub OAuth (Recommended for Hosted Deployments)**
   - Register a GitHub OAuth App in **GitHub Settings → Developer settings → OAuth Apps** with callback URL `http://localhost:3000/api/auth/callback`.
   - Add `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `SESSION_SECRET` to `.env.local` and restart `node server.mjs`.
   - Click **Sign in with GitHub (OAuth)** in **Settings**.

Then enter your **Owner**, **Repository**, and **Branch** (`main`), click **Test Access** to verify write permissions, or **Pull from GitHub** to load an existing repository state.

---

## Local Auto-Save & Manual GitHub Publishing

Central Links separates local editing from remote publishing so you never lose work or trigger accidental commits:

1. **Automatic Local Save**: Whenever you add, rename, or delete a category, or add, edit, reorder, or delete a link, the browser calls `POST /api/local-save`. The server validates the workspace and writes `data/categories.json`, `data/categories/<slug>.json`, and `assets/logos/*` directly to disk while deleting obsolete local `.json` files. The header displays **SAVED LOCALLY** and **READY TO PUSH**.
2. **Manual GitHub Push**: Clicking **Push to GitHub** triggers `POST /api/github/push`, which uses GitHub's **Git Data API** (`git/blobs`, `git/trees`, `git/commits`, `git/refs`):
   - Validates all JSON schemas and destination/logo URLs.
   - Verifies the remote branch head SHA against your last synced SHA (`409` conflict protection).
   - Uploads any new logos from `assets/logos/` as base64 Git blobs.
   - Commits `data/categories.json` and every active `data/categories/<slug>.json`.
   - Deletes obsolete `data/categories/*.json` files from the repository tree.
   - Advances the branch reference in **one single atomic commit** (`force: false`).

---

## Dynamic Category & Link JSON Architecture

### Category Registry (`data/categories.json`)

```json
{
  "version": 1,
  "categories": [
    {
      "id": "category-001",
      "name": "Social Media",
      "slug": "social-media",
      "file": "categories/social-media.json"
    }
  ]
}
```

### Independent Category File (`data/categories/<slug>.json`)

```json
{
  "category": "Social Media",
  "slug": "social-media",
  "links": [
    {
      "id": "instagram",
      "name": "Instagram",
      "logo": "https://raw.githubusercontent.com/USERNAME/REPO/main/assets/logos/instagram-1735140000000.png",
      "url": "https://instagram.com/example"
    }
  ]
}
```

*(Examples above illustrate structure only; `data/categories.json` ships empty with `"categories": []`.)*

---

## Logo Upload Workflow

When adding or editing a link, you can either paste an `http(s)://` image URL or click **Upload**:

- Accepted formats: `.png`, `.jpg`, `.jpeg`, `.webp`, `.svg`, `.gif` up to **2 MB**.
- Base64 `data:` URIs are strictly rejected from JSON feeds.
- Uploaded files are written to `assets/logos/<slug>-<timestamp>.<ext>` locally, previewed from `/assets/logos/...`, and resolved to `https://raw.githubusercontent.com/<owner>/<repo>/<branch>/assets/logos/<filename>` when pushed to GitHub.

---

## Consuming Category JSON Feeds on Any Website

Every category is publicly consumable without installing Central Links or authenticating with GitHub:

```js
const response = await fetch(
  "https://raw.githubusercontent.com/USERNAME/central-links/main/data/categories/social-media.json"
);

const data = await response.json();

data.links.forEach((link) => {
  console.log(link.name);
  console.log(link.logo);
  console.log(link.url);
});
```

Use **Copy URL** on any category card (or **Copy Feed URL** / **Fetch Snippet** inside a category) to grab the exact feed URL for your repository.

---

## Server API Reference

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/api/auth/session` | `GET` | Returns current authentication status and user profile (never tokens) |
| `/api/auth/github` | `GET` | Initiates GitHub OAuth flow with CSRF `state` cookie |
| `/api/auth/callback` | `GET` | Exchanges OAuth code and sets encrypted `cl_session` cookie |
| `/api/auth/pat` | `POST` | Verifies PAT with GitHub and stores it in `cl_session` |
| `/api/auth/logout` | `POST` | Clears session cookie |
| `/api/local-data` | `GET` | Loads `data/categories.json` and `data/categories/*.json` from disk |
| `/api/local-save` | `POST` | Validates and auto-saves JSON feeds and logos to local disk |
| `/api/github/test` | `POST` | Verifies repo existence, push permissions, and target branch |
| `/api/github/load` | `POST` | Pulls `data/categories.json` and category files from GitHub |
| `/api/github/push` | `POST` | Executes an atomic Git Data API commit to GitHub |

---

## Security Model & Reliability

- **No Frontend Token Exposure**: GitHub tokens stay in AES-256-GCM encrypted `HttpOnly` cookies on the server.
- **XSS-Safe Rendering**: All category names, slugs, link titles, and URLs are rendered with `textContent` and validated DOM nodes—never raw `innerHTML`.
- **Strict Validation**: Enforces URL-safe slugs, unique IDs, `http(s)://` URLs, and image size/type limits on both client and server.
- **Safe Destructive Actions**: Deleting categories or links, or overwriting concurrent GitHub updates (`409`), always requires explicit confirmation.
- **Rate Limit & Error Reporting**: Handles GitHub `403`/`429` rate limits and never reports a push as successful until GitHub confirms the branch ref update.

---

## Running Tests

```bash
npm test
```

Runs `node --test tests/*.test.mjs` covering slug generation, category renaming/deletion, link CRUD/reordering, logo & backup validation, AES-256-GCM cookie encryption, atomic Git Data API multi-file commits, `409`/`429` conflict/rate-limit handling, and local server auto-save & auth integration.

---

## License

Released under the [MIT License](LICENSE).
