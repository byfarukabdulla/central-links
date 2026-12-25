import {
  isValidHttpUrl,
  validateWorkspaceState,
} from "../assets/js/validation.js";

const GITHUB_API_BASE = "https://api.github.com";

export class GitHubSyncError extends Error {
  constructor(message, status = 500, details = null) {
    super(message);
    this.name = "GitHubSyncError";
    this.status = status;
    this.details = details;
  }
}

export function buildGitHubHeaders(accessToken) {
  return {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "Central-Links-Admin",
  };
}

export function buildRawUrl({ owner, repo, branch }, repoRelativePath) {
  const encodedPath = repoRelativePath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encodedPath}`;
}

async function githubRequest(accessToken, url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...buildGitHubHeaders(accessToken),
      ...(options.headers || {}),
    },
  });

  if (response.status === 403 || response.status === 429) {
    const remaining = response.headers.get("x-ratelimit-remaining");
    const reset = response.headers.get("x-ratelimit-reset");
    const body = await response.json().catch(() => ({}));
    if (remaining === "0") {
      const resetTime = reset
        ? new Date(Number(reset) * 1000).toLocaleTimeString()
        : "soon";
      throw new GitHubSyncError(
        `GitHub API rate limit exceeded. Limit resets at ${resetTime}.`,
        429
      );
    }
    throw new GitHubSyncError(
      body.message || "GitHub API rejected the request (403 Forbidden).",
      response.status
    );
  }

  return response;
}

export async function verifyGitHubUser(accessToken) {
  const res = await githubRequest(accessToken, `${GITHUB_API_BASE}/user`);
  if (!res.ok) {
    throw new GitHubSyncError(
      "Invalid or expired GitHub credentials.",
      res.status
    );
  }
  const user = await res.json();
  return {
    id: user.id,
    login: user.login,
    name: user.name ?? null,
    avatarUrl: user.avatar_url,
  };
}

export async function listWritableRepos(accessToken) {
  const res = await githubRequest(
    accessToken,
    `${GITHUB_API_BASE}/user/repos?affiliation=owner,collaborator,organization_member&sort=updated&per_page=100`
  );
  if (!res.ok) {
    throw new GitHubSyncError(
      `Failed to fetch your GitHub repositories (${res.status}).`,
      res.status
    );
  }
  const repos = await res.json();
  return repos
    .filter((r) => Boolean(r.permissions?.push || r.permissions?.admin))
    .map((r) => ({
      owner: r.owner.login,
      repo: r.name,
      fullName: r.full_name,
      defaultBranch: r.default_branch || "main",
      isPrivate: Boolean(r.private),
      url: r.html_url,
    }));
}

export async function verifyRepoAccess(accessToken, { owner, repo, branch }) {
  const repoRes = await githubRequest(
    accessToken,
    `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
  );

  if (repoRes.status === 404) {
    throw new GitHubSyncError(
      `Repository "${owner}/${repo}" not found or inaccessible.`,
      404
    );
  }
  if (!repoRes.ok) {
    const err = await repoRes.json().catch(() => ({}));
    throw new GitHubSyncError(
      err.message || `Failed to verify repository (${repoRes.status}).`,
      repoRes.status
    );
  }

  const repoData = await repoRes.json();
  const canPush = Boolean(
    repoData.permissions?.push || repoData.permissions?.admin
  );

  if (!canPush) {
    throw new GitHubSyncError(
      `Your GitHub account does not have write/push permissions on "${repoData.full_name}".`,
      403
    );
  }

  const refRes = await githubRequest(
    accessToken,
    `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`
  );

  if (refRes.status === 404 || refRes.status === 409) {
    throw new GitHubSyncError(
      `Branch "${branch}" does not exist or repository has no commits yet. Initialize the repository with an initial commit on "${branch}".`,
      404
    );
  }
  if (!refRes.ok) {
    const err = await refRes.json().catch(() => ({}));
    throw new GitHubSyncError(
      err.message || `Failed to read branch "${branch}".`,
      refRes.status
    );
  }

  const refData = await refRes.json();
  return {
    fullName: repoData.full_name,
    isPrivate: Boolean(repoData.private),
    defaultBranch: repoData.default_branch,
    canPush,
    headCommitSha: refData.object?.sha || null,
  };
}

async function readJsonFromRepo(accessToken, { owner, repo, branch }, path) {
  const encodedPath = path
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");

  const res = await githubRequest(
    accessToken,
    `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`
  );

  if (res.status === 404) {
    return null;
  }

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new GitHubSyncError(
      err.message || `Failed to read "${path}" (${res.status}).`,
      res.status
    );
  }

  const data = await res.json();
  if (typeof data.content !== "string") {
    throw new GitHubSyncError(`"${path}" is not a readable JSON file.`, 422);
  }

  const text = Buffer.from(data.content.replace(/\n/g, ""), "base64").toString(
    "utf8"
  );
  try {
    return JSON.parse(text);
  } catch {
    throw new GitHubSyncError(`"${path}" contains malformed JSON.`, 422);
  }
}

export async function loadWorkspaceFromGitHub(accessToken, settings) {
  const repoMeta = await verifyRepoAccess(accessToken, settings);
  const rawRegistry = await readJsonFromRepo(
    accessToken,
    settings,
    "data/categories.json"
  );

  if (!rawRegistry) {
    return {
      repoMeta,
      headCommitSha: repoMeta.headCommitSha,
      exists: false,
      registry: { version: 1, categories: [] },
      files: {},
    };
  }

  const categories = Array.isArray(rawRegistry.categories)
    ? rawRegistry.categories
    : [];
  const files = {};

  await Promise.all(
    categories.map(async (cat) => {
      const filePath = cat.file
        ? `data/${cat.file}`
        : `data/categories/${cat.slug}.json`;
      const catJson = await readJsonFromRepo(accessToken, settings, filePath);
      files[cat.slug] = catJson || {
        category: cat.name,
        slug: cat.slug,
        links: [],
      };
    })
  );

  const validated = validateWorkspaceState({
    registry: rawRegistry,
    files,
  });

  if (!validated.valid) {
    throw new GitHubSyncError(
      `Remote repository JSON failed validation: ${validated.errors[0]}`,
      422,
      { errors: validated.errors }
    );
  }

  return {
    repoMeta,
    headCommitSha: repoMeta.headCommitSha,
    exists: true,
    registry: validated.data.registry,
    files: validated.data.files,
  };
}

/**
 * Publishes all category registry updates, category JSON files, uploaded logos,
 * and obsolete file deletions in ONE atomic Git commit using GitHub's Git Data API.
 */
export async function pushWorkspaceToGitHub({
  accessToken,
  settings,
  registry,
  files,
  deletedSlugs = [],
  uploadedLogos = [],
  expectedHeadCommitSha = null,
  commitMessage,
}) {
  // 1. Validate logo uploads and resolve final public raw URLs before validating JSON
  const resolvedFiles = structuredClone(files || {});
  const pendingLogoBlobs = [];

  for (const upload of uploadedLogos) {
    if (
      !upload ||
      typeof upload.path !== "string" ||
      !upload.path.startsWith("assets/logos/") ||
      typeof upload.base64 !== "string" ||
      !upload.base64
    ) {
      throw new GitHubSyncError("Invalid pending logo upload payload.", 400);
    }

    pendingLogoBlobs.push({
      path: upload.path,
      base64: upload.base64,
      publicUrl: buildRawUrl(settings, upload.path),
    });
  }

  // Replace any relative `assets/logos/...` logo references with public raw URLs
  for (const slug of Object.keys(resolvedFiles)) {
    const fileData = resolvedFiles[slug];
    if (Array.isArray(fileData?.links)) {
      fileData.links = fileData.links.map((link) => {
        if (
          typeof link.logo === "string" &&
          link.logo.startsWith("assets/logos/")
        ) {
          return {
            ...link,
            logo: buildRawUrl(settings, link.logo),
          };
        }
        return link;
      });
    }
  }

  // 2. Validate entire workspace JSON structure + URLs strictly
  const validated = validateWorkspaceState({
    registry,
    files: resolvedFiles,
  });
  if (!validated.valid) {
    throw new GitHubSyncError(
      `Validation failed: ${validated.errors[0]}`,
      400,
      { errors: validated.errors }
    );
  }

  for (const slug of Object.keys(validated.data.files)) {
    for (const link of validated.data.files[slug].links) {
      if (!isValidHttpUrl(link.logo)) {
        throw new GitHubSyncError(
          `Link "${link.name}" logo must resolve to a valid http(s):// URL.`,
          400
        );
      }
    }
  }

  // 3. Verify branch ref & detect concurrent modifications
  const repoMeta = await verifyRepoAccess(accessToken, settings);
  const currentHeadSha = repoMeta.headCommitSha;

  const baseRepoUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repo)}`;

  // 4. Read base commit & recursive tree so we know which obsolete files actually exist
  const commitRes = await githubRequest(
    accessToken,
    `${baseRepoUrl}/git/commits/${encodeURIComponent(currentHeadSha)}`
  );
  if (!commitRes.ok) {
    throw new GitHubSyncError("Failed to inspect latest commit on GitHub.", commitRes.status);
  }
  const commitData = await commitRes.json();
  const baseTreeSha = commitData.tree?.sha;

  // Detect concurrent modifications: only conflict if `data/` itself changed remotely
  if (
    expectedHeadCommitSha &&
    currentHeadSha &&
    expectedHeadCommitSha !== currentHeadSha
  ) {
    let dataUnchanged = false;
    try {
      const prevCommitRes = await githubRequest(
        accessToken,
        `${baseRepoUrl}/git/commits/${encodeURIComponent(expectedHeadCommitSha)}`
      );
      if (prevCommitRes.ok) {
        const prevCommit = await prevCommitRes.json();
        const [prevTopRes, currTopRes] = await Promise.all([
          githubRequest(accessToken, `${baseRepoUrl}/git/trees/${encodeURIComponent(prevCommit.tree?.sha)}`),
          githubRequest(accessToken, `${baseRepoUrl}/git/trees/${encodeURIComponent(baseTreeSha)}`),
        ]);
        if (prevTopRes.ok && currTopRes.ok) {
          const [prevTop, currTop] = await Promise.all([prevTopRes.json(), currTopRes.json()]);
          const prevDataSha = (prevTop.tree || []).find((e) => e.path === "data")?.sha || null;
          const currDataSha = (currTop.tree || []).find((e) => e.path === "data")?.sha || null;
          if (prevDataSha && currDataSha && prevDataSha === currDataSha) {
            dataUnchanged = true;
          }
        }
      }
    } catch {
      dataUnchanged = false;
    }

    if (!dataUnchanged) {
      throw new GitHubSyncError(
        "The GitHub branch has newer data changes since you last pulled. Click Overwrite & Push to commit your local workspace, or Cancel to pull from GitHub first.",
        409,
        { latestHeadCommitSha: currentHeadSha }
      );
    }
  }

  const existingTreeRes = await githubRequest(
    accessToken,
    `${baseRepoUrl}/git/trees/${encodeURIComponent(baseTreeSha)}?recursive=1`
  );
  if (!existingTreeRes.ok) {
    throw new GitHubSyncError(
      "Failed to inspect existing repository file tree.",
      existingTreeRes.status
    );
  }
  const existingTreeData = await existingTreeRes.json();
  const existingPaths = new Set(
    (existingTreeData.tree || [])
      .filter((entry) => entry.type === "blob")
      .map((entry) => entry.path)
  );

  // 5. Create Git blobs for any uploaded binary/image logos
  const treeEntries = [];

  for (const logo of pendingLogoBlobs) {
    const blobRes = await githubRequest(accessToken, `${baseRepoUrl}/git/blobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: logo.base64,
        encoding: "base64",
      }),
    });

    if (!blobRes.ok) {
      const err = await blobRes.json().catch(() => ({}));
      throw new GitHubSyncError(
        err.message || `Failed to upload logo "${logo.path}".`,
        blobRes.status
      );
    }

    const blobData = await blobRes.json();
    treeEntries.push({
      path: logo.path,
      mode: "100644",
      type: "blob",
      sha: blobData.sha,
    });
  }

  // 6. Stage data/categories.json and every category JSON file
  const registryContent = `${JSON.stringify(validated.data.registry, null, 2)}\n`;
  treeEntries.push({
    path: "data/categories.json",
    mode: "100644",
    type: "blob",
    content: registryContent,
  });

  const activeCategoryPaths = new Set();
  for (const cat of validated.data.registry.categories) {
    const repoFilePath = `data/${cat.file}`;
    activeCategoryPaths.add(repoFilePath);
    const categoryContent = `${JSON.stringify(validated.data.files[cat.slug], null, 2)}\n`;
    treeEntries.push({
      path: repoFilePath,
      mode: "100644",
      type: "blob",
      content: categoryContent,
    });
  }

  // 7. Delete obsolete category JSON files (deleted categories, renamed slugs, or orphaned data/categories/*.json)
  const pathsToDelete = new Set();
  for (const slug of deletedSlugs) {
    const p = `data/categories/${slug}.json`;
    if (!activeCategoryPaths.has(p) && existingPaths.has(p)) {
      pathsToDelete.add(p);
    }
  }

  // Also clean up any stale data/categories/*.json not in active registry
  for (const existingPath of existingPaths) {
    if (
      existingPath.startsWith("data/categories/") &&
      existingPath.endsWith(".json") &&
      !activeCategoryPaths.has(existingPath)
    ) {
      pathsToDelete.add(existingPath);
    }
  }

  for (const deletePath of pathsToDelete) {
    treeEntries.push({
      path: deletePath,
      mode: "100644",
      type: "blob",
      sha: null,
    });
  }

  // 8. Create Git tree
  const newTreeRes = await githubRequest(accessToken, `${baseRepoUrl}/git/trees`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      base_tree: baseTreeSha,
      tree: treeEntries,
    }),
  });

  if (!newTreeRes.ok) {
    const err = await newTreeRes.json().catch(() => ({}));
    throw new GitHubSyncError(
      err.message || "Failed to create Git tree on GitHub.",
      newTreeRes.status
    );
  }
  const newTreeData = await newTreeRes.json();

  // 9. Create commit
  const message =
    (commitMessage && commitMessage.trim()) ||
    `chore(links): update ${validated.data.registry.categories.length} category feed(s)`;

  const newCommitRes = await githubRequest(
    accessToken,
    `${baseRepoUrl}/git/commits`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message,
        tree: newTreeData.sha,
        parents: [currentHeadSha],
      }),
    }
  );

  if (!newCommitRes.ok) {
    const err = await newCommitRes.json().catch(() => ({}));
    throw new GitHubSyncError(
      err.message || "Failed to create Git commit on GitHub.",
      newCommitRes.status
    );
  }
  const newCommitData = await newCommitRes.json();

  // 10. Advance branch ref (force: false prevents overwriting concurrent commits)
  const updateRefRes = await githubRequest(
    accessToken,
    `${baseRepoUrl}/git/refs/heads/${encodeURIComponent(settings.branch)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sha: newCommitData.sha,
        force: false,
      }),
    }
  );

  if (updateRefRes.status === 422 || updateRefRes.status === 409) {
    const latest = await verifyRepoAccess(accessToken, settings).catch(() => null);
    throw new GitHubSyncError(
      "Concurrent update detected while advancing the GitHub branch reference. Reload the latest branch state and retry.",
      409,
      { latestHeadCommitSha: latest?.headCommitSha || null }
    );
  }

  if (!updateRefRes.ok) {
    const err = await updateRefRes.json().catch(() => ({}));
    throw new GitHubSyncError(
      err.message || "Failed to update branch reference on GitHub.",
      updateRefRes.status
    );
  }

  return {
    ok: true,
    commitSha: newCommitData.sha,
    commitUrl: `https://github.com/${settings.owner}/${settings.repo}/commit/${newCommitData.sha}`,
    registry: validated.data.registry,
    files: validated.data.files,
    deletedPaths: Array.from(pathsToDelete),
    uploadedLogos: pendingLogoBlobs.map((b) => ({
      path: b.path,
      publicUrl: b.publicUrl,
    })),
  };
}
