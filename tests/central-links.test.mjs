import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import {
  generateUniqueCategoryId,
  generateUniqueLinkId,
  generateUniqueSlug,
  isValidHttpUrl,
  normalizeHttpUrl,
  parseGitHubRepoInput,
  slugify,
  validateCategoryFile,
  validateFullBackup,
  validateLogoUploadFile,
  validateWorkspaceState,
} from "../assets/js/validation.js";
import { decryptJson, encryptJson } from "../lib/crypto.mjs";
import {
  GitHubSyncError,
  pushWorkspaceToGitHub,
} from "../lib/github-sync.mjs";
import { createCentralLinksServer } from "../server.mjs";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("Dynamic category and link management rules", () => {
  it("normalizes URLs by defaulting to https:// when omitted and collapsing duplicates", () => {
    assert.equal(normalizeHttpUrl("instagram.com/faruk"), "https://instagram.com/faruk");
    assert.equal(normalizeHttpUrl("https://instagram.com/faruk"), "https://instagram.com/faruk");
    assert.equal(normalizeHttpUrl("http://localhost:3000/img.png"), "http://localhost:3000/img.png");
    assert.equal(normalizeHttpUrl("https://https://example.com"), "https://example.com");
    assert.equal(normalizeHttpUrl("assets/logos/icon.png"), "assets/logos/icon.png");
    assert.equal(isValidHttpUrl(normalizeHttpUrl("example.com/logo.png")), true);
    assert.equal(isValidHttpUrl(normalizeHttpUrl("javascript:alert(1)")), false);
  });

  it("parses GitHub repository URLs and owner/repo shorthand", () => {
    const fromUrl = parseGitHubRepoInput("https://github.com/faruk/central-links");
    assert.equal(fromUrl.valid, true);
    assert.deepEqual(fromUrl.settings, {
      owner: "faruk",
      repo: "central-links",
      branch: "main",
    });

    const fromBranchUrl = parseGitHubRepoInput(
      "https://github.com/faruk/central-links/tree/release"
    );
    assert.equal(fromBranchUrl.valid, true);
    assert.equal(fromBranchUrl.settings.branch, "release");

    const fromShort = parseGitHubRepoInput("faruk/central-links");
    assert.equal(fromShort.valid, true);

    assert.equal(parseGitHubRepoInput("https://gitlab.com/a/b").valid, false);
  });

  it("generates URL-friendly unique slugs and handles duplicates", () => {
    assert.equal(slugify("Social Media"), "social-media");
    assert.equal(slugify("Promotions"), "promotions");
    assert.equal(slugify("Sponsorships & Partners!"), "sponsorships-partners");

    const existing = ["social-media", "social-media-2"];
    assert.equal(
      generateUniqueSlug("Social Media", existing),
      "social-media-3"
    );
  });

  it("generates sequential unique category IDs and unique link IDs", () => {
    assert.equal(generateUniqueCategoryId([]), "category-001");
    assert.equal(
      generateUniqueCategoryId(["category-001", "category-004"]),
      "category-005"
    );

    assert.equal(generateUniqueLinkId("Instagram", []), "instagram");
    assert.equal(
      generateUniqueLinkId("Instagram", ["instagram"]),
      "instagram-2"
    );
  });

  it("supports category creation, renaming, link CRUD/reordering, and deletion validation", () => {
    // 1. Create dynamic categories (zero hardcoded types)
    const slug1 = generateUniqueSlug("Sponsorships", []);
    const id1 = generateUniqueCategoryId([]);
    const registry = {
      version: 1,
      categories: [
        {
          id: id1,
          name: "Sponsorships",
          slug: slug1,
          file: `categories/${slug1}.json`,
        },
      ],
    };

    const files = {
      [slug1]: {
        category: "Sponsorships",
        slug: slug1,
        links: [
          {
            id: generateUniqueLinkId("Acme Partner", []),
            name: "Acme Partner",
            logo: "https://acme.example/logo.png",
            url: "https://acme.example",
          },
          {
            id: generateUniqueLinkId("Beta Sponsor", ["acme-partner"]),
            name: "Beta Sponsor",
            logo: "https://beta.example/logo.png",
            url: "https://beta.example",
          },
        ],
      },
    };

    assert.equal(validateWorkspaceState({ registry, files }).valid, true);

    // 2. Reorder links inside category
    const links = files[slug1].links;
    const [moved] = links.splice(1, 1);
    links.splice(0, 0, moved);
    assert.equal(files[slug1].links[0].name, "Beta Sponsor");

    // 3. Rename category -> updates registry, slug, file path, and category JSON
    const newSlug = generateUniqueSlug("Brand Partners", []);
    registry.categories[0] = {
      ...registry.categories[0],
      name: "Brand Partners",
      slug: newSlug,
      file: `categories/${newSlug}.json`,
    };
    files[newSlug] = {
      category: "Brand Partners",
      slug: newSlug,
      links: files[slug1].links,
    };
    delete files[slug1];

    const afterRename = validateWorkspaceState({ registry, files });
    assert.equal(afterRename.valid, true);
    assert.equal(afterRename.data.files[newSlug].category, "Brand Partners");

    // 4. Delete link & delete category
    files[newSlug].links.splice(0, 1);
    assert.equal(files[newSlug].links.length, 1);

    registry.categories = [];
    delete files[newSlug];
    assert.equal(validateWorkspaceState({ registry, files }).valid, true);
  });

  it("validates logo uploads and rejects base64 data URIs inside JSON", () => {
    assert.equal(
      validateLogoUploadFile({
        name: "logo.png",
        type: "image/png",
        size: 1024,
      }).valid,
      true
    );

    assert.equal(
      validateLogoUploadFile({
        name: "script.exe",
        type: "application/octet-stream",
        size: 1024,
      }).valid,
      false
    );

    assert.equal(
      validateLogoUploadFile({
        name: "huge.png",
        type: "image/png",
        size: 5 * 1024 * 1024,
      }).valid,
      false
    );

    const catCheck = validateCategoryFile({
      category: "Social Media",
      slug: "social-media",
      links: [
        {
          id: "ig",
          name: "Instagram",
          logo: "data:image/png;base64,AAAA",
          url: "https://instagram.com",
        },
      ],
    });
    assert.equal(catCheck.valid, false);
  });

  it("validates full JSON backups and rejects malformed imports", () => {
    const validBackup = {
      version: 1,
      categories: [
        {
          id: "category-001",
          name: "Promotions",
          slug: "promotions",
          file: "categories/promotions.json",
        },
      ],
      files: {
        promotions: {
          category: "Promotions",
          slug: "promotions",
          links: [
            {
              id: "offer-1",
              name: "Offer 1",
              logo: "https://example.com/logo.png",
              url: "https://example.com/offer",
            },
          ],
        },
      },
    };

    assert.equal(validateFullBackup(validBackup).valid, true);

    const invalidBackup = {
      version: 1,
      categories: validBackup.categories,
      files: {}, // Missing promotions file
    };
    assert.equal(validateFullBackup(invalidBackup).valid, false);
  });
});

describe("Server cryptography & atomic GitHub Git Data API publishing", () => {
  it("encrypts and decrypts HTTP-only session tokens securely", () => {
    const secret = "test-session-secret-key-32-bytes";
    const token = encryptJson({ accessToken: "ghp_secret", user: { login: "alice" } }, secret);
    assert.equal(token.includes("ghp_secret"), false);
    assert.deepEqual(decryptJson(token, secret), {
      accessToken: "ghp_secret",
      user: { login: "alice" },
    });
    assert.equal(decryptJson(`${token}tampered`, secret), null);
  });

  it("commits categories.json, category files, uploaded logos, and deletes obsolete files in one commit", async () => {
    const requests = [];
    globalThis.fetch = async (url, options = {}) => {
      const target = String(url);
      requests.push({ method: options.method || "GET", target, body: options.body });

      if (target.endsWith("/repos/alice/central-links")) {
        return new Response(
          JSON.stringify({
            full_name: "alice/central-links",
            private: false,
            default_branch: "main",
            permissions: { push: true },
          }),
          { status: 200 }
        );
      }

      if (target.endsWith("/git/ref/heads/main") && (options.method || "GET") === "GET") {
        return new Response(
          JSON.stringify({ object: { sha: "head-commit-1" } }),
          { status: 200 }
        );
      }

      if (target.endsWith("/git/commits/head-commit-1")) {
        return new Response(
          JSON.stringify({ tree: { sha: "base-tree-1" } }),
          { status: 200 }
        );
      }

      if (target.includes("/git/trees/base-tree-1?recursive=1")) {
        return new Response(
          JSON.stringify({
            tree: [
              { path: "data/categories.json", type: "blob" },
              { path: "data/categories/old-slug.json", type: "blob" },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.endsWith("/git/blobs") && options.method === "POST") {
        return new Response(JSON.stringify({ sha: "logo-blob-sha-1" }), {
          status: 201,
        });
      }

      if (target.endsWith("/git/trees") && options.method === "POST") {
        const parsed = JSON.parse(options.body);
        // Verify tree includes uploaded logo, categories.json, new category file, and deletion of old-slug.json
        const paths = parsed.tree.map((t) => `${t.path}:${t.sha === null ? "DELETE" : "UPSERT"}`);
        assert.equal(paths.includes("assets/logos/insta-1.png:UPSERT"), true);
        assert.equal(paths.includes("data/categories.json:UPSERT"), true);
        assert.equal(paths.includes("data/categories/social-media.json:UPSERT"), true);
        assert.equal(paths.includes("data/categories/old-slug.json:DELETE"), true);

        return new Response(JSON.stringify({ sha: "new-tree-sha-2" }), {
          status: 201,
        });
      }

      if (target.endsWith("/git/commits") && options.method === "POST") {
        return new Response(JSON.stringify({ sha: "new-commit-sha-2" }), {
          status: 201,
        });
      }

      if (target.endsWith("/git/refs/heads/main") && options.method === "PATCH") {
        return new Response(JSON.stringify({ object: { sha: "new-commit-sha-2" } }), {
          status: 200,
        });
      }

      return new Response("Not found", { status: 404 });
    };

    const result = await pushWorkspaceToGitHub({
      accessToken: "gho_test_token",
      settings: { owner: "alice", repo: "central-links", branch: "main" },
      registry: {
        version: 1,
        categories: [
          {
            id: "category-001",
            name: "Social Media",
            slug: "social-media",
            file: "categories/social-media.json",
          },
        ],
      },
      files: {
        "social-media": {
          category: "Social Media",
          slug: "social-media",
          links: [
            {
              id: "instagram",
              name: "Instagram",
              logo: "assets/logos/insta-1.png",
              url: "https://instagram.com/alice",
            },
          ],
        },
      },
      deletedSlugs: ["old-slug"],
      uploadedLogos: [
        { path: "assets/logos/insta-1.png", base64: "iVBORw0KGgo=" },
      ],
      expectedHeadCommitSha: "head-commit-1",
    });

    assert.equal(result.ok, true);
    assert.equal(result.commitSha, "new-commit-sha-2");
    assert.equal(
      result.files["social-media"].links[0].logo,
      "https://raw.githubusercontent.com/alice/central-links/main/assets/logos/insta-1.png"
    );
    assert.deepEqual(result.deletedPaths, ["data/categories/old-slug.json"]);
  });

  it("detects concurrent branch updates (409 conflict) and rate limits (429)", async () => {
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.endsWith("/repos/alice/central-links")) {
        return new Response(
          JSON.stringify({
            full_name: "alice/central-links",
            private: false,
            default_branch: "main",
            permissions: { push: true },
          }),
          { status: 200 }
        );
      }
      if (target.endsWith("/git/ref/heads/main")) {
        return new Response(
          JSON.stringify({ object: { sha: "remote-newer-sha" } }),
          { status: 200 }
        );
      }
      if (target.endsWith("/git/commits/remote-newer-sha")) {
        return new Response(
          JSON.stringify({ tree: { sha: "remote-tree-sha" } }),
          { status: 200 }
        );
      }
      return new Response("Not found", { status: 404 });
    };

    await assert.rejects(
      pushWorkspaceToGitHub({
        accessToken: "gho_test",
        settings: { owner: "alice", repo: "central-links", branch: "main" },
        registry: { version: 1, categories: [] },
        files: {},
        expectedHeadCommitSha: "stale-local-sha",
      }),
      (err) => err instanceof GitHubSyncError && err.status === 409
    );

    // Rate limit 429 check
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
        status: 403,
        headers: {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 60),
        },
      });

    await assert.rejects(
      pushWorkspaceToGitHub({
        accessToken: "gho_test",
        settings: { owner: "alice", repo: "central-links", branch: "main" },
        registry: { version: 1, categories: [] },
        files: {},
      }),
      (err) => err instanceof GitHubSyncError && err.status === 429
    );
  });
});

describe("Local HTTP server integration", () => {
  it("serves index.html, protects push routes, and handles PAT HTTP-only auth cookies", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "central-links-"));
    fs.mkdirSync(path.join(tmpRoot, "data", "categories"), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, "index.html"), "<h1>Central Links</h1>");
    fs.writeFileSync(
      path.join(tmpRoot, "data", "categories.json"),
      JSON.stringify({ version: 1, categories: [] })
    );

    const server = createCentralLinksServer({
      rootDir: tmpRoot,
      sessionSecret: "integration-test-secret-32-chars",
      disableMachineCredentials: true,
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Serves index.html
      const htmlRes = await fetch(`${baseUrl}/`);
      assert.equal(htmlRes.status, 200);
      assert.match(await htmlRes.text(), /Central Links/);

      // 2. Blocks server internals from static download
      const secretRes = await fetch(`${baseUrl}/server.mjs`);
      assert.equal(secretRes.status, 404);

      // 3. Rejects unauthenticated push
      const unauthPush = await fetch(`${baseUrl}/api/github/push`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settings: { owner: "alice", repo: "central-links", branch: "main" },
          registry: { version: 1, categories: [] },
          files: {},
        }),
      });
      assert.equal(unauthPush.status, 401);

      // 4. PAT auth sets HttpOnly cookie and authenticates /api/auth/session
      globalThis.fetch = async (url, opts) => {
        if (String(url) === "https://api.github.com/user") {
          return new Response(
            JSON.stringify({
              id: 42,
              login: "alice",
              name: "Alice",
              avatar_url: "https://avatars.githubusercontent.com/u/42",
            }),
            { status: 200 }
          );
        }
        return originalFetch(url, opts);
      };

      const patRes = await fetch(`${baseUrl}/api/auth/pat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "ghp_valid_token" }),
      });
      assert.equal(patRes.status, 200);
      const setCookie = patRes.headers.get("set-cookie");
      assert.ok(setCookie && setCookie.includes("HttpOnly"));

      const cookiePair = setCookie.split(";")[0];
      const sessionRes = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { Cookie: cookiePair },
      });
      const sessionJson = await sessionRes.json();
      assert.equal(sessionJson.authenticated, true);
      assert.equal(sessionJson.user.login, "alice");

      // 5. Local auto-save writes data/categories.json, category files, logos, and cleans obsolete files
      fs.writeFileSync(
        path.join(tmpRoot, "data", "categories", "obsolete.json"),
        JSON.stringify({ category: "Obsolete", slug: "obsolete", links: [] })
      );

      const localSaveRes = await fetch(`${baseUrl}/api/local-save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          registry: {
            version: 1,
            categories: [
              {
                id: "category-001",
                name: "Social Media",
                slug: "social-media",
                file: "categories/social-media.json",
              },
            ],
          },
          files: {
            "social-media": {
              category: "Social Media",
              slug: "social-media",
              links: [
                {
                  id: "instagram",
                  name: "Instagram",
                  logo: "assets/logos/ig-test.png",
                  url: "https://instagram.com/alice",
                },
              ],
            },
          },
          uploadedLogos: [
            { path: "assets/logos/ig-test.png", base64: "iVBORw0KGgo=" },
          ],
        }),
      });
      assert.equal(localSaveRes.status, 200);
      assert.equal(
        fs.existsSync(path.join(tmpRoot, "data", "categories", "social-media.json")),
        true
      );
      assert.equal(
        fs.existsSync(path.join(tmpRoot, "data", "categories", "obsolete.json")),
        false
      );
      assert.equal(
        fs.existsSync(path.join(tmpRoot, "assets", "logos", "ig-test.png")),
        true
      );
    } finally {
      server.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
