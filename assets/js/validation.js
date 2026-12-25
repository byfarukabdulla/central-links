const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const REPO_SEGMENT_REGEX = /^[a-zA-Z0-9._-]+$/;
const BRANCH_REGEX = /^[a-zA-Z0-9._/-]+$/;
const SAFE_LOGO_PATH_REGEX = /^assets\/logos\/[a-zA-Z0-9._-]+$/;

export const MAX_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB
export const ALLOWED_LOGO_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
  "image/gif",
]);
export const ALLOWED_LOGO_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "webp",
  "svg",
  "gif",
]);

export function slugify(text, fallback = "category") {
  const cleaned = String(text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

  return cleaned || fallback;
}

export function generateUniqueSlug(name, existingSlugs, fallback = "category") {
  const taken = new Set(
    Array.from(existingSlugs || []).map((s) => String(s).toLowerCase())
  );
  const base = slugify(name, fallback);
  if (!taken.has(base)) return base;

  let counter = 2;
  while (taken.has(`${base}-${counter}`)) {
    counter += 1;
  }
  return `${base}-${counter}`;
}

export function generateUniqueCategoryId(existingIds) {
  const taken = new Set(Array.from(existingIds || []));
  let maxNum = 0;
  for (const id of taken) {
    const match = /^category-(\d+)$/.exec(String(id));
    if (match) {
      maxNum = Math.max(maxNum, Number.parseInt(match[1], 10));
    }
  }

  let next = maxNum + 1;
  let candidate = `category-${String(next).padStart(3, "0")}`;
  while (taken.has(candidate)) {
    next += 1;
    candidate = `category-${String(next).padStart(3, "0")}`;
  }
  return candidate;
}

export function generateUniqueLinkId(name, existingIds) {
  const taken = new Set(
    Array.from(existingIds || []).map((id) => String(id).toLowerCase())
  );
  const base = slugify(name, "link");
  if (!taken.has(base)) return base;

  let counter = 2;
  while (taken.has(`${base}-${counter}`)) {
    counter += 1;
  }
  return `${base}-${counter}`;
}

export function isValidSlug(value) {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 64 &&
    SLUG_REGEX.test(value)
  );
}

export function isValidId(value) {
  return typeof value === "string" && ID_REGEX.test(value.trim());
}

export function isValidHttpUrl(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      Boolean(parsed.hostname) &&
      (parsed.hostname.includes(".") || parsed.hostname === "localhost")
    );
  } catch {
    return false;
  }
}

export function normalizeHttpUrl(value) {
  if (typeof value !== "string") return "";
  let trimmed = value.trim();
  if (!trimmed) return "";

  // Collapse accidental duplicate http(s):// prefixes (e.g., pasting over prefilled https://)
  trimmed = trimmed.replace(/^(https?:\/\/){2,}/i, (match) => {
    return /^http:\/\//i.test(match) ? "http://" : "https://";
  });

  if (
    /^https?:\/\//i.test(trimmed) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) ||
    trimmed.startsWith("assets/logos/")
  ) {
    return trimmed;
  }

  return `https://${trimmed.replace(/^\/+/, "")}`;
}

export function isValidLogoReference(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  return isValidHttpUrl(trimmed) || SAFE_LOGO_PATH_REGEX.test(trimmed);
}

export function validateLogoUploadFile({ name, type, size }) {
  const errors = [];
  const fileName = String(name || "");
  const ext = fileName.includes(".")
    ? fileName.split(".").pop().toLowerCase()
    : "";

  if (!ALLOWED_LOGO_EXTENSIONS.has(ext)) {
    errors.push(
      "Unsupported image extension. Allowed: PNG, JPG, JPEG, WEBP, SVG, GIF."
    );
  }

  if (type && !ALLOWED_LOGO_MIME_TYPES.has(type)) {
    errors.push(
      "Unsupported image MIME type. Allowed: PNG, JPG, JPEG, WEBP, SVG, GIF."
    );
  }

  if (typeof size !== "number" || size <= 0) {
    errors.push("Logo file appears to be empty.");
  } else if (size > MAX_LOGO_BYTES) {
    errors.push("Logo file must be 2 MB or smaller.");
  }

  return {
    valid: errors.length === 0,
    errors,
    ext,
  };
}

export function parseGitHubRepoInput(input, branchOverride = "") {
  const raw = String(input || "").trim();
  if (!raw) {
    return { valid: false, error: "Enter a GitHub repository URL or owner/repo." };
  }

  let owner = "";
  let repo = "";
  let detectedBranch = "";

  if (raw.includes("://") || raw.startsWith("github.com/")) {
    try {
      const normalized = raw.startsWith("github.com/") ? `https://${raw}` : raw;
      const parsed = new URL(normalized);
      if (!/^(www\.)?github\.com$/i.test(parsed.hostname)) {
        return { valid: false, error: "URL must be a github.com repository link." };
      }
      const parts = parsed.pathname
        .replace(/^\/+|\/+$/g, "")
        .split("/")
        .filter(Boolean);
      if (parts.length < 2) {
        return { valid: false, error: "GitHub URL must include owner and repository name." };
      }
      owner = parts[0];
      repo = parts[1].replace(/\.git$/i, "");
      if (parts[2] === "tree" && parts[3]) {
        detectedBranch = parts.slice(3).join("/");
      }
    } catch {
      return { valid: false, error: "Invalid GitHub repository URL." };
    }
  } else {
    const parts = raw
      .replace(/^\/+|\/+$/g, "")
      .replace(/\.git$/i, "")
      .split("/")
      .filter(Boolean);
    if (parts.length !== 2) {
      return {
        valid: false,
        error: "Use owner/repo or a full https://github.com/owner/repo link.",
      };
    }
    owner = parts[0];
    repo = parts[1];
  }

  const branch = String(branchOverride || detectedBranch || "main").trim();
  return validateRepoSettings({ owner, repo, branch });
}

export function validateRepoSettings(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { valid: false, error: "Repository settings must be an object." };
  }

  const owner = typeof input.owner === "string" ? input.owner.trim() : "";
  const repo = typeof input.repo === "string" ? input.repo.trim() : "";
  const branch =
    typeof input.branch === "string" && input.branch.trim()
      ? input.branch.trim()
      : "main";

  if (!owner || !REPO_SEGMENT_REGEX.test(owner)) {
    return { valid: false, error: "Enter a valid GitHub username or owner." };
  }
  if (!repo || !REPO_SEGMENT_REGEX.test(repo)) {
    return { valid: false, error: "Enter a valid GitHub repository name." };
  }
  if (!BRANCH_REGEX.test(branch) || branch.includes("..")) {
    return { valid: false, error: "Enter a valid GitHub branch name." };
  }

  return {
    valid: true,
    settings: { owner, repo, branch },
  };
}

export function validateLink(link, index = 0, seenIds = new Set()) {
  const errors = [];
  const prefix = `links[${index}]`;

  if (!link || typeof link !== "object" || Array.isArray(link)) {
    return {
      valid: false,
      errors: [`${prefix}: Link entry must be an object.`],
    };
  }

  const id = typeof link.id === "string" ? link.id.trim() : "";
  const name = typeof link.name === "string" ? link.name.trim() : "";
  const logo = typeof link.logo === "string" ? link.logo.trim() : "";
  const url = typeof link.url === "string" ? link.url.trim() : "";

  if (!id || !isValidId(id)) {
    errors.push(`${prefix}: Link ID is required and must be alphanumeric/slug.`);
  } else if (seenIds.has(id.toLowerCase())) {
    errors.push(`${prefix}: Duplicate link ID "${id}".`);
  } else {
    seenIds.add(id.toLowerCase());
  }

  if (!name) {
    errors.push(`${prefix}: Link name is required.`);
  }

  if (!logo) {
    errors.push(`${prefix}: Logo URL or uploaded logo is required.`);
  } else if (logo.startsWith("data:")) {
    errors.push(
      `${prefix}: Base64 data URIs are not allowed in JSON. Use a URL or logo upload.`
    );
  } else if (!isValidLogoReference(logo)) {
    errors.push(
      `${prefix}: Logo must be a valid http(s):// URL or assets/logos/ path.`
    );
  }

  if (!url) {
    errors.push(`${prefix}: Destination URL is required.`);
  } else if (!isValidHttpUrl(url)) {
    errors.push(`${prefix}: Destination URL must be a valid http(s):// URL.`);
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    link: { id, name, logo, url },
  };
}

export function validateCategoryFile(input) {
  const errors = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { valid: false, errors: ["Category JSON must be an object."] };
  }

  const category =
    typeof input.category === "string" ? input.category.trim() : "";
  const slug = typeof input.slug === "string" ? input.slug.trim() : "";

  if (!category) {
    errors.push('Category JSON must include a non-empty "category" name.');
  }
  if (!isValidSlug(slug)) {
    errors.push(
      'Category JSON must include a valid URL-friendly "slug" (lowercase letters, numbers, hyphens).'
    );
  }
  if (!Array.isArray(input.links)) {
    errors.push('Category JSON must include a "links" array.');
    return { valid: false, errors };
  }

  const seenIds = new Set();
  const normalizedLinks = [];
  input.links.forEach((item, index) => {
    const res = validateLink(item, index, seenIds);
    if (!res.valid) {
      errors.push(...res.errors);
    } else {
      normalizedLinks.push(res.link);
    }
  });

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    data: {
      category,
      slug,
      links: normalizedLinks,
    },
  };
}

export function validateCategoriesRegistry(input) {
  const errors = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { valid: false, errors: ["categories.json must be a JSON object."] };
  }

  const version =
    typeof input.version === "number" &&
    Number.isInteger(input.version) &&
    input.version >= 1
      ? input.version
      : null;

  if (version === null) {
    errors.push('categories.json must have a positive integer "version".');
  }

  if (!Array.isArray(input.categories)) {
    errors.push('categories.json must have a "categories" array.');
    return { valid: false, errors };
  }

  const seenIds = new Set();
  const seenSlugs = new Set();
  const normalized = [];

  input.categories.forEach((item, index) => {
    const prefix = `categories[${index}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push(`${prefix}: Category entry must be an object.`);
      return;
    }

    const id = typeof item.id === "string" ? item.id.trim() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const slug = typeof item.slug === "string" ? item.slug.trim() : "";
    const expectedFile = `categories/${slug}.json`;
    const file =
      typeof item.file === "string" && item.file.trim()
        ? item.file.trim()
        : expectedFile;

    if (!id || !isValidId(id)) {
      errors.push(`${prefix}: Valid category "id" is required.`);
    } else if (seenIds.has(id.toLowerCase())) {
      errors.push(`${prefix}: Duplicate category id "${id}".`);
    } else {
      seenIds.add(id.toLowerCase());
    }

    if (!name) {
      errors.push(`${prefix}: Category "name" is required.`);
    }

    if (!isValidSlug(slug)) {
      errors.push(`${prefix}: Category "slug" must be lowercase URL-safe.`);
    } else if (seenSlugs.has(slug)) {
      errors.push(`${prefix}: Duplicate category slug "${slug}".`);
    } else {
      seenSlugs.add(slug);
    }

    if (file !== expectedFile) {
      errors.push(`${prefix}: Expected "file" to be "${expectedFile}".`);
    }

    if (id && name && isValidSlug(slug) && file === expectedFile) {
      normalized.push({ id, name, slug, file });
    }
  });

  if (errors.length > 0 || version === null) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    data: {
      version,
      categories: normalized,
    },
  };
}

export function validateWorkspaceState({ registry, files }) {
  const errors = [];
  const regResult = validateCategoriesRegistry(registry);
  if (!regResult.valid) {
    return { valid: false, errors: regResult.errors };
  }

  if (!files || typeof files !== "object" || Array.isArray(files)) {
    return {
      valid: false,
      errors: ["Category files map must be an object keyed by slug."],
    };
  }

  const normalizedFiles = {};
  for (const cat of regResult.data.categories) {
    const fileObj = files[cat.slug];
    if (!fileObj) {
      errors.push(
        `Missing category file data for "${cat.name}" (${cat.slug}).`
      );
      continue;
    }

    const fileResult = validateCategoryFile(fileObj);
    if (!fileResult.valid) {
      errors.push(
        ...fileResult.errors.map((e) => `[${cat.slug}] ${e}`)
      );
      continue;
    }

    if (fileResult.data.slug !== cat.slug) {
      errors.push(
        `[${cat.slug}] Category file slug "${fileResult.data.slug}" does not match registry slug.`
      );
      continue;
    }

    normalizedFiles[cat.slug] = {
      ...fileResult.data,
      category: cat.name,
    };
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    data: {
      registry: regResult.data,
      files: normalizedFiles,
    },
  };
}

export function validateFullBackup(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      valid: false,
      errors: ["Backup file must be a valid JSON object."],
    };
  }

  const registry = {
    version: input.version ?? 1,
    categories: input.categories,
  };

  return validateWorkspaceState({
    registry,
    files: input.files,
  });
}
