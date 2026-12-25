# Central Links

Manage unlimited dynamic link categories locally and publish independent JSON feeds to your GitHub repository with one click.

## Uses

- **Central Link Hub**: Update links once and reflect changes across multiple websites, portfolios, bio pages, and apps.
- **Independent Category Feeds**: Every category generates its own JSON file (`data/categories/<slug>.json`) so each site fetches only the links it needs:

```js
const res = await fetch(
  "https://raw.githubusercontent.com/YOUR_USERNAME/YOUR_REPO/main/data/categories/social-media.json"
);
const { links } = await res.json();
```

- **Custom Branding**: Attach external logo URLs or upload images directly into `assets/logos/`.

## Benefits

- **Zero Database & Zero Paid APIs**: Uses plain JSON files and GitHub Raw URLs as the single source of truth.
- **Zero Dependencies**: Built with HTML, CSS, Vanilla JavaScript, and Node.js built-in modules only.
- **Instant Local Auto-Save**: Every edit saves immediately to local `data/` files and IndexedDB—no lost work.
- **Manual Atomic GitHub Push**: Pushes all JSON files, logo uploads, and deleted categories in a single commit using your local Git / GitHub CLI session (no token pasting in the UI).
- **Dynamic & Responsive**: Works on mobile, tablet, and desktop with zero hardcoded categories.

## How to Download & Run

1. **Clone the repository** (requires [Node.js 18+](https://nodejs.org/) and [GitHub CLI](https://cli.github.com/) signed in via `gh auth login` for pushing):

```bash
git clone https://github.com/byfarukabdulla/central-links.git
cd central-links
node server.mjs
```

2. Open **http://localhost:3000** in your browser.
3. Enter your target GitHub repository URL (e.g. `https://github.com/username/repo`) and click **Save Repository**.
4. Add categories and links, then click **Push to GitHub** whenever you are ready to publish.

## Credit

> made by faruk with hate got you man btw thank you soo much to use that

Released under the [MIT License](LICENSE).
