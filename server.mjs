import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  decryptJson,
  encryptJson,
  generateRandomToken,
  timingSafeEqualStrings,
} from "./lib/crypto.mjs";
import {
  buildRawUrl,
  GitHubSyncError,
  listWritableRepos,
  loadWorkspaceFromGitHub,
  pushWorkspaceToGitHub,
  verifyGitHubUser,
  verifyRepoAccess,
} from "./lib/github-sync.mjs";
import {
  parseGitHubRepoInput,
  validateRepoSettings,
  validateWorkspaceState,
} from "./assets/js/validation.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadDotEnv(rootDir) {
  for (const filename of [".env.local", ".env"]) {
    const envPath = path.join(rootDir, filename);
    if (!fs.existsSync(envPath)) continue;
    const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      const val = trimmed
        .slice(eqIdx + 1)
        .trim()
        .replace(/^['"]|['"]$/g, "");
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}

loadDotEnv(__dirname);

const SESSION_COOKIE = "cl_session";
const OAUTH_STATE_COOKIE = "cl_oauth_state";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
};

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const map = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    map[key] = decodeURIComponent(value);
  }
  return map;
}

function serializeCookie(name, value, { maxAge, httpOnly = true, secure = false } = {}) {
  const segments = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "SameSite=Lax",
  ];
  if (httpOnly) segments.push("HttpOnly");
  if (secure) segments.push("Secure");
  if (typeof maxAge === "number") segments.push(`Max-Age=${maxAge}`);
  return segments.join("; ");
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new GitHubSyncError("Request payload too large.", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new GitHubSyncError("Invalid JSON request body.", 400));
      }
    });
    req.on("error", () => {
      reject(new GitHubSyncError("Failed to read request body.", 400));
    });
  });
}

function isAllowedGitHubUser(login) {
  const raw = (process.env.ALLOWED_GITHUB_USERS || "").trim();
  if (!raw) return true;
  const list = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return list.length === 0 || list.includes(String(login).toLowerCase());
}

function detectLocalGitOrigin(rootDir) {
  let current = rootDir;
  for (let i = 0; i < 3; i += 1) {
    const gitConfigPath = path.join(current, ".git", "config");
    if (fs.existsSync(gitConfigPath)) {
      try {
        const text = fs.readFileSync(gitConfigPath, "utf8");
        const match = /\[remote\s+"origin"\][^[]*?url\s*=\s*(.+)/i.exec(text);
        if (match && match[1]) {
          const rawUrl = match[1].trim();
          const sshMatch = /^git@github\.com:([^/]+)\/(.+?)(?:\.git)?$/i.exec(rawUrl);
          if (sshMatch) {
            return { owner: sshMatch[1], repo: sshMatch[2], branch: "main" };
          }
          const parsed = parseGitHubRepoInput(rawUrl);
          if (parsed.valid) {
            return parsed.settings;
          }
        }
      } catch {
        return null;
      }
      break;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function getGhCliToken() {
  return new Promise((resolve) => {
    execFile("gh", ["auth", "token"], { timeout: 3000 }, (err, stdout) => {
      if (err) return resolve(null);
      const token = String(stdout || "").trim();
      resolve(token || null);
    });
  });
}

function getGitCredentialToken() {
  return new Promise((resolve) => {
    try {
      const child = spawn("git", ["credential", "fill"], {
        stdio: ["pipe", "pipe", "ignore"],
      });
      let out = "";
      const timer = setTimeout(() => {
        child.kill();
        resolve(null);
      }, 3000);
      child.stdout.on("data", (chunk) => {
        out += chunk.toString("utf8");
      });
      child.on("error", () => {
        clearTimeout(timer);
        resolve(null);
      });
      child.on("close", () => {
        clearTimeout(timer);
        const match = /^password=(.+)$/m.exec(out);
        resolve(match ? match[1].trim() : null);
      });
      child.stdin.write("protocol=https\nhost=github.com\n\n");
      child.stdin.end();
    } catch {
      resolve(null);
    }
  });
}

async function resolveLocalMachineGitHubToken() {
  if (process.env.GITHUB_TOKEN?.trim()) {
    return { token: process.env.GITHUB_TOKEN.trim(), source: "env" };
  }
  const ghToken = await getGhCliToken();
  if (ghToken) {
    return { token: ghToken, source: "gh-cli" };
  }
  const gitToken = await getGitCredentialToken();
  if (gitToken) {
    return { token: gitToken, source: "git-credential" };
  }
  return null;
}

async function pullPublicRawWorkspace(settings) {
  const registryUrl = `${buildRawUrl(settings, "data/categories.json")}?t=${Date.now()}`;
  const regRes = await fetch(registryUrl);
  if (regRes.status === 404) {
    return {
      headCommitSha: null,
      exists: false,
      registry: { version: 1, categories: [] },
      files: {},
    };
  }
  if (!regRes.ok) {
    throw new GitHubSyncError(
      `Failed to fetch ${settings.owner}/${settings.repo} (${regRes.status}). Make sure the repository exists and is public (or sign in via gh CLI).`,
      regRes.status
    );
  }
  const registry = await regRes.json();
  const categories = Array.isArray(registry.categories) ? registry.categories : [];
  const files = {};
  await Promise.all(
    categories.map(async (cat) => {
      const relPath = cat.file ? `data/${cat.file}` : `data/categories/${cat.slug}.json`;
      const catRes = await fetch(`${buildRawUrl(settings, relPath)}?t=${Date.now()}`);
      files[cat.slug] = catRes.ok
        ? await catRes.json()
        : { category: cat.name, slug: cat.slug, links: [] };
    })
  );
  return {
    headCommitSha: null,
    exists: true,
    registry,
    files,
  };
}

export function createCentralLinksServer(options = {}) {
  const rootDir = options.rootDir || __dirname;
  const sessionSecret =
    options.sessionSecret ||
    (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
      ? process.env.SESSION_SECRET
      : generateRandomToken(32));

  const isProd = process.env.NODE_ENV === "production";

  function getSession(req) {
    const cookies = parseCookies(req);
    const token = cookies[SESSION_COOKIE];
    if (!token) return null;
    const session = decryptJson(token, sessionSecret);
    if (!session || typeof session.expiresAt !== "number") return null;
    if (Date.now() > session.expiresAt) return null;
    if (!session.accessToken || !session.user?.login) return null;
    if (!isAllowedGitHubUser(session.user.login)) return null;
    return session;
  }

  const disableMachineCredentials = Boolean(options.disableMachineCredentials);
  let cachedMachineAuth = null;
  let inFlightMachineAuth = null;

  async function resolveAuthContext(req) {
    const session = getSession(req);
    if (session) {
      return {
        accessToken: session.accessToken,
        user: session.user,
        authMode: session.authMode,
      };
    }

    if (disableMachineCredentials) {
      return null;
    }

    if (
      cachedMachineAuth &&
      Date.now() - cachedMachineAuth.fetchedAt < 600_000
    ) {
      return cachedMachineAuth;
    }

    if (inFlightMachineAuth) {
      return inFlightMachineAuth;
    }

    inFlightMachineAuth = (async () => {
      const localCreds = await resolveLocalMachineGitHubToken();
      if (!localCreds) {
        return null;
      }

      try {
        const user = await verifyGitHubUser(localCreds.token);
        if (!isAllowedGitHubUser(user.login)) {
          return null;
        }
        cachedMachineAuth = {
          accessToken: localCreds.token,
          user,
          authMode: localCreds.source,
          fetchedAt: Date.now(),
        };
        return cachedMachineAuth;
      } catch {
        return null;
      } finally {
        inFlightMachineAuth = null;
      }
    })();

    return inFlightMachineAuth;
  }

  function getOAuthConfig(req) {
    const clientId = (process.env.GITHUB_CLIENT_ID || "").trim();
    const clientSecret = (process.env.GITHUB_CLIENT_SECRET || "").trim();
    const host = req.headers.host || "localhost:3000";
    const proto = req.headers["x-forwarded-proto"] || (isProd ? "https" : "http");
    const appUrl = (process.env.APP_URL || `${proto}://${host}`).replace(/\/+$/, "");

    return {
      configured: Boolean(clientId && clientSecret),
      clientId,
      clientSecret,
      appUrl,
    };
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = decodeURIComponent(reqUrl.pathname);

    try {
      // --- Auth: Session Status ---
      if (req.method === "GET" && pathname === "/api/auth/session") {
        const authCtx = await resolveAuthContext(req);
        const oauth = getOAuthConfig(req);
        return sendJson(res, 200, {
          authenticated: Boolean(authCtx),
          authMode: authCtx ? authCtx.authMode : null,
          user: authCtx ? authCtx.user : null,
          oauthConfigured: oauth.configured,
          detectedOrigin: detectLocalGitOrigin(rootDir),
        });
      }

      // --- GitHub: List Writable Repositories ---
      if (req.method === "GET" && pathname === "/api/github/repos") {
        const authCtx = await resolveAuthContext(req);
        if (!authCtx) {
          return sendJson(res, 401, {
            error: "No local GitHub credentials found. Sign in with 'gh auth login' or Git in your terminal.",
          });
        }
        const repos = await listWritableRepos(authCtx.accessToken);
        return sendJson(res, 200, {
          repos,
          detectedOrigin: detectLocalGitOrigin(rootDir),
        });
      }

      // --- Auth: Start GitHub OAuth ---
      if (req.method === "GET" && pathname === "/api/auth/github") {
        const oauth = getOAuthConfig(req);
        if (!oauth.configured) {
          res.writeHead(302, {
            Location: `/?auth_error=${encodeURIComponent("GitHub OAuth is not configured on the server. Use a server-stored Personal Access Token or configure GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET.")}`,
          });
          return res.end();
        }

        const state = generateRandomToken(24);
        const params = new URLSearchParams({
          client_id: oauth.clientId,
          redirect_uri: `${oauth.appUrl}/api/auth/callback`,
          scope: "repo",
          state,
        });

        res.writeHead(302, {
          Location: `https://github.com/login/oauth/authorize?${params.toString()}`,
          "Set-Cookie": serializeCookie(OAUTH_STATE_COOKIE, state, {
            maxAge: 600,
            secure: isProd,
          }),
        });
        return res.end();
      }

      // --- Auth: GitHub OAuth Callback ---
      if (req.method === "GET" && pathname === "/api/auth/callback") {
        const oauth = getOAuthConfig(req);
        const code = reqUrl.searchParams.get("code");
        const state = reqUrl.searchParams.get("state");
        const err = reqUrl.searchParams.get("error");
        const cookies = parseCookies(req);
        const expectedState = cookies[OAUTH_STATE_COOKIE];

        const failRedirect = (message) => {
          res.writeHead(302, {
            Location: `/?auth_error=${encodeURIComponent(message)}`,
            "Set-Cookie": serializeCookie(OAUTH_STATE_COOKIE, "", {
              maxAge: 0,
              secure: isProd,
            }),
          });
          return res.end();
        };

        if (err) {
          return failRedirect(
            reqUrl.searchParams.get("error_description") || `OAuth declined: ${err}`
          );
        }

        if (
          !oauth.configured ||
          !code ||
          !state ||
          !expectedState ||
          !timingSafeEqualStrings(state, expectedState)
        ) {
          return failRedirect("Invalid or expired OAuth state.");
        }

        const tokenRes = await fetch(
          "https://github.com/login/oauth/access_token",
          {
            method: "POST",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              client_id: oauth.clientId,
              client_secret: oauth.clientSecret,
              code,
              redirect_uri: `${oauth.appUrl}/api/auth/callback`,
            }),
          }
        );

        const tokenData = await tokenRes.json();
        if (!tokenData.access_token) {
          return failRedirect(
            tokenData.error_description || "Failed to obtain GitHub OAuth token."
          );
        }

        const user = await verifyGitHubUser(tokenData.access_token);
        if (!isAllowedGitHubUser(user.login)) {
          return failRedirect(`User @${user.login} is not authorized.`);
        }

        const cookieToken = encryptJson(
          {
            accessToken: tokenData.access_token,
            authMode: "oauth",
            user,
            expiresAt: Date.now() + SESSION_TTL_MS,
          },
          sessionSecret
        );

        res.writeHead(302, {
          Location: "/",
          "Set-Cookie": [
            serializeCookie(OAUTH_STATE_COOKIE, "", { maxAge: 0, secure: isProd }),
            serializeCookie(SESSION_COOKIE, cookieToken, {
              maxAge: 60 * 60 * 24 * 7,
              secure: isProd,
            }),
          ],
        });
        return res.end();
      }

      // --- Auth: Server-held Personal Access Token (for local self-hosted usage) ---
      if (req.method === "POST" && pathname === "/api/auth/pat") {
        const body = await readJsonBody(req);
        const token = typeof body.token === "string" ? body.token.trim() : "";
        if (!token) {
          return sendJson(res, 400, { error: "GitHub Personal Access Token is required." });
        }

        const user = await verifyGitHubUser(token);
        if (!isAllowedGitHubUser(user.login)) {
          return sendJson(res, 403, {
            error: `GitHub user @${user.login} is not in ALLOWED_GITHUB_USERS.`,
          });
        }

        const cookieToken = encryptJson(
          {
            accessToken: token,
            authMode: "pat",
            user,
            expiresAt: Date.now() + SESSION_TTL_MS,
          },
          sessionSecret
        );

        return sendJson(
          res,
          200,
          { ok: true, user, authMode: "pat" },
          {
            "Set-Cookie": serializeCookie(SESSION_COOKIE, cookieToken, {
              maxAge: 60 * 60 * 24 * 7,
              secure: isProd,
            }),
          }
        );
      }

      // --- Auth: Logout ---
      if (req.method === "POST" && pathname === "/api/auth/logout") {
        return sendJson(
          res,
          200,
          { ok: true },
          {
            "Set-Cookie": serializeCookie(SESSION_COOKIE, "", {
              maxAge: 0,
              secure: isProd,
            }),
          }
        );
      }

      // --- GitHub: Test Connection & Branch ---
      if (req.method === "POST" && pathname === "/api/github/test") {
        const body = await readJsonBody(req);
        const validated = validateRepoSettings(body);
        if (!validated.valid) {
          return sendJson(res, 400, { error: validated.error });
        }

        const authCtx = await resolveAuthContext(req);
        if (!authCtx) {
          // Verify public repo availability via raw URL / public API
          const publicCheck = await fetch(
            `https://api.github.com/repos/${encodeURIComponent(validated.settings.owner)}/${encodeURIComponent(validated.settings.repo)}`,
            { headers: { "User-Agent": "Central-Links-Admin" } }
          );
          if (!publicCheck.ok) {
            return sendJson(res, 404, {
              error: `Repository "${validated.settings.owner}/${validated.settings.repo}" not found. Also ensure GitHub CLI ('gh auth login') or Git credentials are available to push.`,
            });
          }
          const repoData = await publicCheck.json();
          return sendJson(res, 200, {
            ok: true,
            repo: {
              fullName: repoData.full_name,
              canPush: false,
            },
          });
        }

        const meta = await verifyRepoAccess(
          authCtx.accessToken,
          validated.settings
        );
        return sendJson(res, 200, { ok: true, repo: meta });
      }

      // --- GitHub: Load Existing Categories & Links ---
      if (req.method === "POST" && pathname === "/api/github/load") {
        const body = await readJsonBody(req);
        const validated = validateRepoSettings(body);
        if (!validated.valid) {
          return sendJson(res, 400, { error: validated.error });
        }

        const authCtx = await resolveAuthContext(req);
        if (!authCtx) {
          const publicData = await pullPublicRawWorkspace(validated.settings);
          return sendJson(res, 200, publicData);
        }

        const data = await loadWorkspaceFromGitHub(
          authCtx.accessToken,
          validated.settings
        );
        return sendJson(res, 200, data);
      }

      // --- GitHub: Atomic Multi-File Push (Manual Trigger Only) ---
      if (req.method === "POST" && pathname === "/api/github/push") {
        const authCtx = await resolveAuthContext(req);
        if (!authCtx) {
          return sendJson(res, 401, {
            error:
              "GitHub push credentials not found on this machine. Run 'gh auth login' or sign in with Git in your terminal, then click Push to GitHub.",
          });
        }

        const body = await readJsonBody(req);
        const validated = validateRepoSettings(body.settings);
        if (!validated.valid) {
          return sendJson(res, 400, { error: validated.error });
        }

        // Collect any logo files stored locally in assets/logos/ referenced by links
        const uploadedLogos = Array.isArray(body.uploadedLogos)
          ? [...body.uploadedLogos]
          : [];
        const seenLogoPaths = new Set(uploadedLogos.map((u) => u.path));
        const { owner, repo, branch } = validated.settings;
        const rawLogoPrefix = `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/assets/logos/`;

        for (const fileObj of Object.values(body.files || {})) {
          for (const link of fileObj?.links || []) {
            if (typeof link.logo !== "string") continue;
            let logoPath = null;
            if (link.logo.startsWith("assets/logos/")) {
              logoPath = link.logo;
            } else if (link.logo.startsWith(rawLogoPrefix)) {
              const filename = decodeURIComponent(link.logo.slice(rawLogoPrefix.length));
              if (filename && !filename.includes("/") && !filename.includes("..")) {
                logoPath = `assets/logos/${filename}`;
              }
            } else {
              try {
                const parsedLogoUrl = new URL(link.logo);
                if (parsedLogoUrl.pathname.startsWith("/assets/logos/")) {
                  const filename = decodeURIComponent(
                    parsedLogoUrl.pathname.slice("/assets/logos/".length)
                  );
                  if (filename && !filename.includes("/") && !filename.includes("..")) {
                    logoPath = `assets/logos/${filename}`;
                  }
                }
              } catch {
                // Non-URL logo reference already handled above
              }
            }
            if (logoPath && !seenLogoPaths.has(logoPath)) {
              const diskPath = path.resolve(rootDir, logoPath);
              if (diskPath.startsWith(path.join(rootDir, "assets", "logos")) && fs.existsSync(diskPath)) {
                uploadedLogos.push({
                  path: logoPath,
                  base64: fs.readFileSync(diskPath).toString("base64"),
                });
                seenLogoPaths.add(logoPath);
              }
            }
          }
        }

        const result = await pushWorkspaceToGitHub({
          accessToken: authCtx.accessToken,
          settings: validated.settings,
          registry: body.registry,
          files: body.files,
          deletedSlugs: Array.isArray(body.deletedSlugs) ? body.deletedSlugs : [],
          uploadedLogos,
          expectedHeadCommitSha:
            typeof body.expectedHeadCommitSha === "string"
              ? body.expectedHeadCommitSha
              : null,
          commitMessage:
            typeof body.commitMessage === "string" ? body.commitMessage : "",
        });

        return sendJson(res, 200, result);
      }

      // --- Local Auto-Save (writes data/categories.json, data/categories/*.json, and assets/logos/*) ---
      if (req.method === "POST" && pathname === "/api/local-save") {
        const body = await readJsonBody(req);
        const validated = validateWorkspaceState({
          registry: body.registry,
          files: body.files,
        });

        if (!validated.valid) {
          return sendJson(res, 400, {
            error: validated.errors[0] || "Validation failed.",
            errors: validated.errors,
          });
        }

        const dataDir = path.join(rootDir, "data");
        const categoriesDir = path.join(dataDir, "categories");
        const logosDir = path.join(rootDir, "assets", "logos");
        fs.mkdirSync(categoriesDir, { recursive: true });
        fs.mkdirSync(logosDir, { recursive: true });

        // Persist any newly uploaded logos locally under assets/logos/
        const savedLogos = [];
        for (const upload of Array.isArray(body.uploadedLogos) ? body.uploadedLogos : []) {
          if (
            !upload ||
            typeof upload.path !== "string" ||
            !/^assets\/logos\/[a-zA-Z0-9._-]+$/.test(upload.path) ||
            typeof upload.base64 !== "string" ||
            !upload.base64
          ) {
            return sendJson(res, 400, { error: "Invalid logo upload payload." });
          }
          const destPath = path.resolve(rootDir, upload.path);
          if (!destPath.startsWith(logosDir)) {
            return sendJson(res, 400, { error: "Invalid logo path." });
          }
          fs.writeFileSync(destPath, Buffer.from(upload.base64, "base64"));
          savedLogos.push(upload.path);
        }

        // Write data/categories.json
        fs.writeFileSync(
          path.join(dataDir, "categories.json"),
          `${JSON.stringify(validated.data.registry, null, 2)}\n`,
          "utf8"
        );

        // Write each active category file
        const activeFiles = new Set();
        for (const cat of validated.data.registry.categories) {
          const filename = `${cat.slug}.json`;
          activeFiles.add(filename);
          fs.writeFileSync(
            path.join(categoriesDir, filename),
            `${JSON.stringify(validated.data.files[cat.slug], null, 2)}\n`,
            "utf8"
          );
        }

        // Remove obsolete category JSON files locally
        for (const entry of fs.readdirSync(categoriesDir)) {
          if (entry.endsWith(".json") && !activeFiles.has(entry)) {
            fs.unlinkSync(path.join(categoriesDir, entry));
          }
        }

        return sendJson(res, 200, {
          ok: true,
          savedAt: new Date().toISOString(),
          savedLogos,
        });
      }

      // --- Local Workspace Seed (reads local data/categories.json & data/categories/*.json) ---
      if (req.method === "GET" && pathname === "/api/local-data") {
        const regPath = path.join(rootDir, "data", "categories.json");
        if (!fs.existsSync(regPath)) {
          return sendJson(res, 200, {
            registry: { version: 1, categories: [] },
            files: {},
          });
        }

        const registry = JSON.parse(fs.readFileSync(regPath, "utf8"));
        const files = {};
        for (const cat of registry.categories || []) {
          const filePath = path.join(
            rootDir,
            "data",
            cat.file || `categories/${cat.slug}.json`
          );
          if (fs.existsSync(filePath)) {
            files[cat.slug] = JSON.parse(fs.readFileSync(filePath, "utf8"));
          } else {
            files[cat.slug] = {
              category: cat.name,
              slug: cat.slug,
              links: [],
            };
          }
        }
        return sendJson(res, 200, { registry, files });
      }

      // --- Static File Serving (index.html, favicon, assets/*, data/*) ---
      if (req.method === "GET" || req.method === "HEAD") {
        const relPath =
          pathname === "/"
            ? "index.html"
            : pathname === "/favicon.ico"
              ? "assets/favicon.svg"
              : pathname.replace(/^\/+/, "");
        const resolved = path.resolve(rootDir, relPath);

        // Prevent path traversal and block reading server source/env files directly
        const allowedTop =
          relPath === "index.html" ||
          relPath.startsWith("assets/") ||
          relPath.startsWith("data/");

        if (
          !resolved.startsWith(rootDir) ||
          !allowedTop ||
          !fs.existsSync(resolved) ||
          fs.statSync(resolved).isDirectory()
        ) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          return res.end("Not found");
        }

        const ext = path.extname(resolved).toLowerCase();
        const contentType = MIME_TYPES[ext] || "application/octet-stream";
        const headers = {
          "Content-Type": contentType,
          "Cache-Control": "no-store",
        };
        if (relPath.startsWith("data/")) {
          headers["Access-Control-Allow-Origin"] = "*";
        }
        res.writeHead(200, headers);

        if (req.method === "HEAD") {
          return res.end();
        }
        return fs.createReadStream(resolved).pipe(res);
      }

      return sendJson(res, 405, { error: "Method not allowed." });
    } catch (err) {
      if (err instanceof GitHubSyncError) {
        return sendJson(res, err.status, {
          error: err.message,
          ...(err.details || {}),
        });
      }
      return sendJson(res, 500, {
        error: err instanceof Error ? err.message : "Internal server error.",
      });
    }
  });

  server.warmAuthCache = () => {
    if (!disableMachineCredentials) {
      resolveAuthContext({ headers: {} }).catch(() => null);
    }
  };

  return server;
}

// Start server when run directly via `node server.mjs`
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const port = Number.parseInt(process.env.PORT || "3000", 10);
  const server = createCentralLinksServer();
  server.listen(port, () => {
    console.log(`Central Links running at http://localhost:${port}`);
    server.warmAuthCache();
  });
}
