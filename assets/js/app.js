import {
  connectWithPat,
  fetchSessionStatus,
  fetchWritableRepos,
  loadFromGitHub,
  loadLocalWorkspaceData,
  logoutSession,
  pushToGitHub,
  saveLocalWorkspaceData,
  testGitHubConnection,
} from "./api.js";
import {
  closeModal,
  openModal,
  renderCategoriesList,
  renderLinksList,
  showErrorBanner,
  showToast,
} from "./ui.js";
import {
  generateUniqueCategoryId,
  generateUniqueLinkId,
  generateUniqueSlug,
  isValidHttpUrl,
  isValidLogoReference,
  isValidSlug,
  normalizeHttpUrl,
  parseGitHubRepoInput,
  slugify,
  validateLogoUploadFile,
  validateRepoSettings,
  validateWorkspaceState,
} from "./validation.js";

const META_STORAGE_KEY = "central_links_meta_v2";

const state = {
  registry: { version: 1, categories: [] },
  files: {},
  deletedSlugs: [],
  pendingLogos: {},
  repoSettings: { owner: "", repo: "", branch: "main" },
  headCommitSha: null,
  localSaveStatus: "idle", // "idle" | "saving" | "saved" | "error"
  unpushedChanges: false,
  activeView: "dashboard", // "dashboard" | "about"
  selectedSlug: null,
  categorySearch: "",
  linkSearch: "",
  editingCategorySlug: null,
  editingLinkIndex: null,
  writableRepos: [],
  detectedOrigin: null,
  auth: {
    authenticated: false,
    user: null,
    oauthConfigured: false,
    authMode: null,
  },
};

const dom = {
  repoSubtitle: document.getElementById("repoSubtitle"),
  repoStatusDot: document.getElementById("repoStatusDot"),
  localSaveBadge: document.getElementById("localSaveBadge"),
  unpushedBadge: document.getElementById("unpushedBadge"),
  errorBanner: document.getElementById("errorBanner"),
  toastRegion: document.getElementById("toastRegion"),
  categoriesView: document.getElementById("categoriesView"),
  categoryDetailView: document.getElementById("categoryDetailView"),
  aboutView: document.getElementById("aboutView"),
  totalCategoriesCount: document.getElementById("totalCategoriesCount"),
  totalLinksCount: document.getElementById("totalLinksCount"),
  categorySearchInput: document.getElementById("categorySearchInput"),
  categoriesList: document.getElementById("categoriesList"),
  detailCategoryName: document.getElementById("detailCategoryName"),
  detailCategoryFile: document.getElementById("detailCategoryFile"),
  detailLinksCount: document.getElementById("detailLinksCount"),
  linkSearchInput: document.getElementById("linkSearchInput"),
  linksList: document.getElementById("linksList"),
  pushGitHubBtn: document.getElementById("pushGitHubBtn"),
  copyCategoryFeedBtn: document.getElementById("copyCategoryFeedBtn"),
  // Category modal
  categoryModalTitle: document.getElementById("categoryModalTitle"),
  categoryForm: document.getElementById("categoryForm"),
  categoryNameInput: document.getElementById("categoryNameInput"),
  categorySlugInput: document.getElementById("categorySlugInput"),
  categoryFilePreview: document.getElementById("categoryFilePreview"),
  categoryFormError: document.getElementById("categoryFormError"),
  // Link modal
  linkModalTitle: document.getElementById("linkModalTitle"),
  linkForm: document.getElementById("linkForm"),
  linkNameInput: document.getElementById("linkNameInput"),
  linkLogoInput: document.getElementById("linkLogoInput"),
  linkLogoFileInput: document.getElementById("linkLogoFileInput"),
  linkLogoPreviewWrap: document.getElementById("linkLogoPreviewWrap"),
  linkLogoPreviewImg: document.getElementById("linkLogoPreviewImg"),
  linkLogoPreviewLabel: document.getElementById("linkLogoPreviewLabel"),
  linkUrlInput: document.getElementById("linkUrlInput"),
  linkFormError: document.getElementById("linkFormError"),
  // Settings modal
  authStatusBadge: document.getElementById("authStatusBadge"),
  authStatusDetail: document.getElementById("authStatusDetail"),
  oauthSignInLink: document.getElementById("oauthSignInLink"),
  signOutBtn: document.getElementById("signOutBtn"),
  patAuthForm: document.getElementById("patAuthForm"),
  patTokenInput: document.getElementById("patTokenInput"),
  repoSettingsForm: document.getElementById("repoSettingsForm"),
  repoPickerWrap: document.getElementById("repoPickerWrap"),
  repoSelect: document.getElementById("repoSelect"),
  repoUrlInput: document.getElementById("repoUrlInput"),
  settingsFormError: document.getElementById("settingsFormError"),
  // Feed modal
  feedRawUrlText: document.getElementById("feedRawUrlText"),
  feedSnippetCode: document.getElementById("feedSnippetCode"),
};

function buildPublicRawUrl(repoRelativePath) {
  const { owner, repo, branch } = state.repoSettings;
  if (!owner || !repo) {
    return `${window.location.origin}/${repoRelativePath.replace(/^\/+/, "")}`;
  }
  const cleanBranch = branch || "main";
  return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(cleanBranch)}/${repoRelativePath}`;
}

function resolveLogoPreviewSrc(logoValue) {
  if (!logoValue) return "";
  if (state.pendingLogos[logoValue]?.previewUrl) {
    return state.pendingLogos[logoValue].previewUrl;
  }
  if (logoValue.startsWith("assets/logos/")) {
    return `/${logoValue}`;
  }
  // If logo points to our repo's raw assets/logos/ URL, preview locally too before pushing
  const marker = "/assets/logos/";
  const idx = logoValue.indexOf(marker);
  if (idx !== -1 && logoValue.startsWith("https://raw.githubusercontent.com/")) {
    const filename = logoValue.slice(idx + marker.length);
    if (filename && !filename.includes("/")) {
      return `/assets/logos/${filename}`;
    }
  }
  if (isValidHttpUrl(logoValue)) return logoValue;
  return "";
}

function saveMetaToStorage() {
  try {
    localStorage.setItem(
      META_STORAGE_KEY,
      JSON.stringify({
        repoSettings: state.repoSettings,
        headCommitSha: state.headCommitSha,
        deletedSlugs: state.deletedSlugs,
        unpushedChanges: state.unpushedChanges,
      })
    );
  } catch {
    // Ignore storage errors
  }
}

async function autoSaveLocally(newUploads = []) {
  state.localSaveStatus = "saving";
  renderHeader();

  try {
    await saveLocalWorkspaceData({
      registry: state.registry,
      files: state.files,
      uploadedLogos: newUploads,
    });
    state.localSaveStatus = "saved";
  } catch (err) {
    state.localSaveStatus = "error";
    showErrorBanner(
      dom.errorBanner,
      `Local auto-save failed: ${err.message}`
    );
  }

  saveMetaToStorage();
  renderAll();
}

async function commitLocalChange(newUploads = []) {
  state.unpushedChanges = true;
  await autoSaveLocally(newUploads);
}

function markPushedToGitHub() {
  state.unpushedChanges = false;
  state.deletedSlugs = [];
  saveMetaToStorage();
  renderAll();
}

function renderHeader() {
  const { owner, repo, branch } = state.repoSettings;
  const hasRepo = Boolean(owner && repo);

  if (hasRepo && state.auth.authenticated) {
    dom.repoStatusDot.className = "status-dot dot-ok";
    dom.repoSubtitle.textContent = `${owner}/${repo} @ ${branch || "main"} (@${state.auth.user?.login})`;
  } else if (hasRepo) {
    dom.repoStatusDot.className = "status-dot dot-warn";
    dom.repoSubtitle.textContent = `${owner}/${repo} @ ${branch || "main"} (Sign in via Settings)`;
  } else {
    dom.repoStatusDot.className = "status-dot dot-muted";
    dom.repoSubtitle.textContent = "Configure GitHub repository in Settings";
  }

  if (state.localSaveStatus === "saving") {
    dom.localSaveBadge.className = "badge badge-muted";
    dom.localSaveBadge.textContent = "SAVING LOCALLY...";
    dom.localSaveBadge.classList.remove("hidden");
  } else if (state.localSaveStatus === "saved") {
    dom.localSaveBadge.className = "badge badge-ok";
    dom.localSaveBadge.textContent = "SAVED LOCALLY";
    dom.localSaveBadge.classList.remove("hidden");
  } else if (state.localSaveStatus === "error") {
    dom.localSaveBadge.className = "badge badge-warn";
    dom.localSaveBadge.textContent = "LOCAL SAVE ERROR";
    dom.localSaveBadge.classList.remove("hidden");
  } else {
    dom.localSaveBadge.classList.add("hidden");
  }

  dom.unpushedBadge.classList.toggle("hidden", !state.unpushedChanges);
}

function renderAuthSection() {
  const { authenticated, user, oauthConfigured, authMode } = state.auth;
  dom.oauthSignInLink.classList.toggle(
    "hidden",
    authenticated || !oauthConfigured
  );
  dom.signOutBtn.classList.toggle("hidden", !authenticated);

  if (authenticated && user) {
    dom.authStatusBadge.className = "badge badge-ok";
    dom.authStatusBadge.textContent = `Connected (@${user.login})`;
    dom.authStatusDetail.textContent =
      authMode === "oauth"
        ? "Authenticated via GitHub OAuth (encrypted HTTP-only server cookie)."
        : "Authenticated via server-stored token (encrypted HTTP-only cookie).";
  } else {
    dom.authStatusBadge.className = "badge badge-muted";
    dom.authStatusBadge.textContent = "Not authenticated";
    dom.authStatusDetail.textContent = oauthConfigured
      ? "Sign in with GitHub OAuth or connect a Personal Access Token on the server."
      : "Connect a GitHub Personal Access Token (stored strictly on the server).";
  }

  renderRepoPicker();
}

function renderRepoPicker() {
  const repos = state.writableRepos || [];
  if (!state.auth.authenticated || repos.length === 0) {
    dom.repoPickerWrap.classList.add("hidden");
    return;
  }

  dom.repoPickerWrap.classList.remove("hidden");
  while (dom.repoSelect.options.length > 1) {
    dom.repoSelect.remove(1);
  }

  for (const r of repos) {
    const opt = document.createElement("option");
    opt.value = `${r.owner}/${r.repo}`;
    opt.textContent = `${r.fullName} (${r.defaultBranch})`;
    dom.repoSelect.appendChild(opt);
  }

  const currentFull =
    state.repoSettings.owner && state.repoSettings.repo
      ? `${state.repoSettings.owner}/${state.repoSettings.repo}`
      : "";
  dom.repoSelect.value = repos.some((r) => r.fullName === currentFull)
    ? currentFull
    : "";
}

async function loadAuthenticatedRepos() {
  if (!state.auth.authenticated) {
    state.writableRepos = [];
    renderRepoPicker();
    return;
  }

  try {
    const data = await fetchWritableRepos();
    state.writableRepos = data.repos || [];
    if (data.detectedOrigin) {
      state.detectedOrigin = data.detectedOrigin;
    }

    // Auto-select repository if none configured yet so authenticated Push works immediately
    if (!state.repoSettings.owner || !state.repoSettings.repo) {
      const originMatch = state.detectedOrigin
        ? state.writableRepos.find(
            (r) =>
              r.owner.toLowerCase() === state.detectedOrigin.owner.toLowerCase() &&
              r.repo.toLowerCase() === state.detectedOrigin.repo.toLowerCase()
          )
        : null;

      const centralLinksMatch = state.writableRepos.find(
        (r) => r.repo.toLowerCase() === "central-links"
      );

      const autoPicked =
        originMatch ||
        centralLinksMatch ||
        (state.writableRepos.length === 1 ? state.writableRepos[0] : null);

      if (autoPicked) {
        state.repoSettings = {
          owner: autoPicked.owner,
          repo: autoPicked.repo,
          branch: autoPicked.defaultBranch || "main",
        };
        saveMetaToStorage();
      }
    }

    renderHeader();
    renderRepoPicker();
    if (state.repoSettings.owner && state.repoSettings.repo && !dom.repoUrlInput.value) {
      dom.repoUrlInput.value = `https://github.com/${state.repoSettings.owner}/${state.repoSettings.repo}`;
    }
  } catch {
    // Non-fatal: user can still paste any repo URL manually
  }
}

function renderAll() {
  renderHeader();
  renderAuthSection();

  const categories = state.registry.categories || [];
  const totalLinks = categories.reduce((sum, cat) => {
    const file = state.files[cat.slug];
    return sum + (Array.isArray(file?.links) ? file.links.length : 0);
  }, 0);

  dom.totalCategoriesCount.textContent = String(categories.length);
  dom.totalLinksCount.textContent = String(totalLinks);

  if (state.activeView === "about") {
    dom.categoriesView.classList.add("hidden");
    dom.categoryDetailView.classList.add("hidden");
    dom.aboutView.classList.remove("hidden");
    return;
  }

  dom.aboutView.classList.add("hidden");

  if (!state.selectedSlug) {
    dom.categoriesView.classList.remove("hidden");
    dom.categoryDetailView.classList.add("hidden");

    const q = state.categorySearch.trim().toLowerCase();
    const visibleCategories = q
      ? categories.filter(
          (c) =>
            c.name.toLowerCase().includes(q) ||
            c.slug.toLowerCase().includes(q)
        )
      : categories;

    renderCategoriesList(dom.categoriesList, visibleCategories, state.files, {
      getFeedUrl: (cat) => buildPublicRawUrl(`data/${cat.file}`),
      onAddCategory: () => openCategoryModal(null),
      onOpen: (cat) => {
        state.selectedSlug = cat.slug;
        state.linkSearch = "";
        dom.linkSearchInput.value = "";
        renderAll();
      },
      onCopyUrl: async (cat, buttonEl) => {
        const rawUrl = buildPublicRawUrl(`data/${cat.file}`);
        await navigator.clipboard.writeText(rawUrl);
        const original = buttonEl.textContent;
        buttonEl.textContent = "Copied!";
        setTimeout(() => {
          buttonEl.textContent = original;
        }, 1200);
        showToast(dom.toastRegion, `Copied ${rawUrl}`, "ok");
      },
      onEdit: (cat) => openCategoryModal(cat),
      onDelete: (cat) => requestDeleteCategory(cat),
    });
  } else {
    const activeCat = categories.find((c) => c.slug === state.selectedSlug);
    if (!activeCat) {
      state.selectedSlug = null;
      renderAll();
      return;
    }

    const feedUrl = buildPublicRawUrl(`data/${activeCat.file}`);
    dom.categoriesView.classList.add("hidden");
    dom.categoryDetailView.classList.remove("hidden");
    dom.detailCategoryName.textContent = activeCat.name;
    dom.detailCategoryFile.textContent = feedUrl;
    dom.detailCategoryFile.href = feedUrl;

    const allLinks = state.files[activeCat.slug]?.links || [];
    const q = state.linkSearch.trim().toLowerCase();
    const indexedMatches = allLinks
      .map((link, idx) => ({ link, idx }))
      .filter(
        ({ link }) =>
          !q ||
          link.name.toLowerCase().includes(q) ||
          link.url.toLowerCase().includes(q) ||
          link.id.toLowerCase().includes(q)
      );

    dom.detailLinksCount.textContent = `${indexedMatches.length} OF ${allLinks.length} LINKS`;

    const linksToRender = q ? indexedMatches.map((m) => m.link) : allLinks;
    renderLinksList(dom.linksList, linksToRender, resolveLogoPreviewSrc, {
      onAddLink: () => openLinkModal(null),
      onMove: (fromIdx, toIdx) => {
        if (q) return;
        moveLink(activeCat.slug, fromIdx, toIdx);
      },
      onEdit: (renderedIdx) => {
        const realIdx = q ? indexedMatches[renderedIdx].idx : renderedIdx;
        openLinkModal(realIdx);
      },
      onDelete: (renderedIdx) => {
        const realIdx = q ? indexedMatches[renderedIdx].idx : renderedIdx;
        requestDeleteLink(activeCat.slug, realIdx);
      },
    });
  }
}

function askConfirmation({
  title,
  message,
  confirmLabel = "Confirm",
  danger = true,
}) {
  return new Promise((resolve) => {
    document.getElementById("confirmModalTitle").textContent = title;
    document.getElementById("confirmModalMessage").textContent = message;
    const okBtn = document.getElementById("confirmOkBtn");
    const cancelBtn = document.getElementById("confirmCancelBtn");
    okBtn.textContent = confirmLabel;
    okBtn.className = danger ? "btn btn-danger" : "btn btn-primary";

    const cleanup = (result) => {
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      closeModal("confirmModal");
      resolve(result);
    };

    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);

    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
    openModal("confirmModal");
  });
}

let slugManuallyEdited = false;

function openCategoryModal(category) {
  state.editingCategorySlug = category ? category.slug : null;
  slugManuallyEdited = Boolean(category);
  dom.categoryFormError.classList.add("hidden");

  if (category) {
    dom.categoryModalTitle.textContent = "Edit Category";
    dom.categoryNameInput.value = category.name;
    dom.categorySlugInput.value = category.slug;
    dom.categoryFilePreview.textContent = buildPublicRawUrl(
      `data/categories/${category.slug}.json`
    );
  } else {
    dom.categoryModalTitle.textContent = "Add Category";
    dom.categoryNameInput.value = "";
    dom.categorySlugInput.value = "";
    dom.categoryFilePreview.textContent = buildPublicRawUrl(
      "data/categories/category.json"
    );
  }

  openModal("categoryModal");
  dom.categoryNameInput.focus();
}

async function handleCategorySubmit(e) {
  e.preventDefault();
  const name = dom.categoryNameInput.value.trim();
  const rawSlug = dom.categorySlugInput.value.trim();
  dom.categoryFormError.classList.add("hidden");

  if (!name) {
    dom.categoryFormError.textContent = "Category Name is required.";
    dom.categoryFormError.classList.remove("hidden");
    return;
  }

  const otherSlugs = state.registry.categories
    .filter((c) => c.slug !== state.editingCategorySlug)
    .map((c) => c.slug);

  const slug = rawSlug
    ? rawSlug.toLowerCase()
    : generateUniqueSlug(name, otherSlugs);

  if (!isValidSlug(slug)) {
    dom.categoryFormError.textContent =
      "Slug must contain only lowercase letters, numbers, and hyphens.";
    dom.categoryFormError.classList.remove("hidden");
    return;
  }

  if (otherSlugs.includes(slug)) {
    dom.categoryFormError.textContent = `Slug "${slug}" is already used by another category.`;
    dom.categoryFormError.classList.remove("hidden");
    return;
  }

  if (state.editingCategorySlug) {
    const oldSlug = state.editingCategorySlug;
    const oldFile = state.files[oldSlug] || {
      category: name,
      slug: oldSlug,
      links: [],
    };

    state.registry.categories = state.registry.categories.map((c) =>
      c.slug === oldSlug
        ? { ...c, name, slug, file: `categories/${slug}.json` }
        : c
    );

    if (oldSlug !== slug) {
      delete state.files[oldSlug];
      if (!state.deletedSlugs.includes(oldSlug)) {
        state.deletedSlugs.push(oldSlug);
      }
      if (state.selectedSlug === oldSlug) {
        state.selectedSlug = slug;
      }
    }

    state.files[slug] = {
      category: name,
      slug,
      links: oldFile.links || [],
    };
    state.deletedSlugs = state.deletedSlugs.filter((s) => s !== slug);
    showToast(dom.toastRegion, `Updated "${name}" locally.`, "ok");
  } else {
    const uniqueSlug = otherSlugs.includes(slug)
      ? generateUniqueSlug(name, otherSlugs)
      : slug;
    const id = generateUniqueCategoryId(
      state.registry.categories.map((c) => c.id)
    );
    state.registry.categories.push({
      id,
      name,
      slug: uniqueSlug,
      file: `categories/${uniqueSlug}.json`,
    });
    state.files[uniqueSlug] = {
      category: name,
      slug: uniqueSlug,
      links: [],
    };
    state.deletedSlugs = state.deletedSlugs.filter((s) => s !== uniqueSlug);
    showToast(dom.toastRegion, `Added "${name}" and saved locally.`, "ok");
  }

  closeModal("categoryModal");
  await commitLocalChange();
}

async function requestDeleteCategory(category) {
  const linkCount = state.files[category.slug]?.links?.length || 0;
  const confirmed = await askConfirmation({
    title: "Delete Category?",
    message: `Delete "${category.name}" and its ${linkCount} link(s)?`,
    confirmLabel: "Delete Category",
  });
  if (!confirmed) return;

  state.registry.categories = state.registry.categories.filter(
    (c) => c.slug !== category.slug
  );
  delete state.files[category.slug];
  if (!state.deletedSlugs.includes(category.slug)) {
    state.deletedSlugs.push(category.slug);
  }
  if (state.selectedSlug === category.slug) {
    state.selectedSlug = null;
  }
  showToast(dom.toastRegion, `Deleted "${category.name}" locally.`, "warn");
  await commitLocalChange();
}

function updateLinkLogoPreview(value) {
  const normalized = normalizeHttpUrl(value);
  const src = resolveLogoPreviewSrc(normalized);
  if (src) {
    dom.linkLogoPreviewImg.src = src;
    dom.linkLogoPreviewLabel.textContent = normalized.includes("assets/logos/")
      ? "Local logo saved in assets/logos/"
      : "Logo preview";
    dom.linkLogoPreviewWrap.classList.remove("hidden");
  } else {
    dom.linkLogoPreviewWrap.classList.add("hidden");
  }
}

function openLinkModal(linkIndex) {
  state.editingLinkIndex = linkIndex;
  dom.linkFormError.classList.add("hidden");
  dom.linkLogoFileInput.value = "";

  const activeFile = state.files[state.selectedSlug];
  if (linkIndex !== null && activeFile?.links?.[linkIndex]) {
    const existing = activeFile.links[linkIndex];
    dom.linkModalTitle.textContent = "Edit Link";
    dom.linkNameInput.value = existing.name;
    dom.linkLogoInput.value = existing.logo;
    dom.linkUrlInput.value = existing.url;
    updateLinkLogoPreview(existing.logo);
  } else {
    dom.linkModalTitle.textContent = "Add New Link";
    dom.linkNameInput.value = "";
    dom.linkLogoInput.value = "";
    dom.linkUrlInput.value = "https://";
    dom.linkLogoPreviewWrap.classList.add("hidden");
  }

  openModal("linkModal");
  dom.linkNameInput.focus();
}

let pendingFormLogoUpload = null;

async function handleLogoFileSelected(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  dom.linkFormError.classList.add("hidden");

  const validation = validateLogoUploadFile({
    name: file.name,
    type: file.type,
    size: file.size,
  });

  if (!validation.valid) {
    dom.linkFormError.textContent = validation.errors[0];
    dom.linkFormError.classList.remove("hidden");
    dom.linkLogoFileInput.value = "";
    return;
  }

  const baseName = slugify(
    dom.linkNameInput.value || file.name.replace(/\.[^.]+$/, ""),
    "logo"
  );
  const filename = `${baseName}-${Date.now()}.${validation.ext}`;
  const repoPath = `assets/logos/${filename}`;

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const base64 = btoa(binary);
  const previewUrl = URL.createObjectURL(file);

  pendingFormLogoUpload = { path: repoPath, base64, previewUrl };
  state.pendingLogos[repoPath] = pendingFormLogoUpload;

  const resolvedValue =
    state.repoSettings.owner && state.repoSettings.repo
      ? buildPublicRawUrl(repoPath)
      : repoPath;

  state.pendingLogos[resolvedValue] = pendingFormLogoUpload;

  dom.linkLogoInput.value = resolvedValue;
  updateLinkLogoPreview(resolvedValue);
}

async function handleLinkSubmit(e) {
  e.preventDefault();
  dom.linkFormError.classList.add("hidden");

  const name = dom.linkNameInput.value.trim();
  const logo = normalizeHttpUrl(dom.linkLogoInput.value);
  const url = normalizeHttpUrl(dom.linkUrlInput.value);
  dom.linkLogoInput.value = logo;
  dom.linkUrlInput.value = url;

  if (!name) {
    dom.linkFormError.textContent = "Name is required.";
    dom.linkFormError.classList.remove("hidden");
    return;
  }

  if (!logo || logo.startsWith("data:") || !isValidLogoReference(logo)) {
    dom.linkFormError.textContent =
      "Provide a valid Logo URL (e.g. example.com/logo.png) or upload a logo image.";
    dom.linkFormError.classList.remove("hidden");
    return;
  }

  if (!url || url === "https://" || !isValidHttpUrl(url)) {
    dom.linkFormError.textContent =
      "Provide a valid Destination URL (e.g. instagram.com/example).";
    dom.linkFormError.classList.remove("hidden");
    return;
  }

  const activeFile = state.files[state.selectedSlug];
  if (!activeFile) return;

  if (state.editingLinkIndex !== null) {
    const existing = activeFile.links[state.editingLinkIndex];
    activeFile.links[state.editingLinkIndex] = {
      id: existing.id,
      name,
      logo,
      url,
    };
    showToast(dom.toastRegion, `Updated "${name}" locally.`, "ok");
  } else {
    const existingIds = activeFile.links.map((l) => l.id);
    const id = generateUniqueLinkId(name, existingIds);
    activeFile.links.push({ id, name, logo, url });
    showToast(dom.toastRegion, `Added "${name}" and saved locally.`, "ok");
  }

  const uploadsToSave = pendingFormLogoUpload
    ? [{ path: pendingFormLogoUpload.path, base64: pendingFormLogoUpload.base64 }]
    : [];
  pendingFormLogoUpload = null;

  closeModal("linkModal");
  await commitLocalChange(uploadsToSave);
}

async function requestDeleteLink(slug, index) {
  const link = state.files[slug]?.links?.[index];
  if (!link) return;
  const confirmed = await askConfirmation({
    title: "Delete Link?",
    message: `Remove "${link.name}" from this category?`,
    confirmLabel: "Delete Link",
  });
  if (!confirmed) return;

  state.files[slug].links.splice(index, 1);
  showToast(dom.toastRegion, `Removed "${link.name}" locally.`, "warn");
  await commitLocalChange();
}

async function moveLink(slug, fromIndex, toIndex) {
  const links = state.files[slug]?.links;
  if (!links || toIndex < 0 || toIndex >= links.length) return;
  const [moved] = links.splice(fromIndex, 1);
  links.splice(toIndex, 0, moved);
  await commitLocalChange();
}

async function handlePushToGitHub() {
  if (!state.auth.authenticated) {
    showToast(
      dom.toastRegion,
      "Sign in to GitHub in Settings before pushing.",
      "warn"
    );
    openSettingsModal();
    return;
  }

  // If user pasted a repo link in Settings without clicking Save Repository, parse it directly
  if ((!state.repoSettings.owner || !state.repoSettings.repo) && dom.repoUrlInput.value.trim()) {
    const parsedFromInput = parseGitHubRepoInput(dom.repoUrlInput.value);
    if (parsedFromInput.valid) {
      state.repoSettings = parsedFromInput.settings;
      saveMetaToStorage();
    }
  }

  const settingsCheck = validateRepoSettings(state.repoSettings);
  if (!settingsCheck.valid) {
    showToast(
      dom.toastRegion,
      "Select or paste your GitHub repository link in Settings.",
      "warn"
    );
    openSettingsModal();
    return;
  }

  const resolvedFiles = structuredClone(state.files);
  const uploadMap = new Map();

  for (const slug of Object.keys(resolvedFiles)) {
    const fileData = resolvedFiles[slug];
    if (!Array.isArray(fileData?.links)) continue;
    fileData.links = fileData.links.map((link) => {
      const pending = state.pendingLogos[link.logo];
      if (pending) {
        uploadMap.set(pending.path, {
          path: pending.path,
          base64: pending.base64,
        });
        return {
          ...link,
          logo: buildPublicRawUrl(pending.path),
        };
      }
      if (typeof link.logo === "string") {
        if (link.logo.startsWith("assets/logos/")) {
          return {
            ...link,
            logo: buildPublicRawUrl(link.logo),
          };
        }
        const localLogoPrefix = `${window.location.origin}/assets/logos/`;
        if (link.logo.startsWith(localLogoPrefix)) {
          const filename = link.logo.slice(localLogoPrefix.length);
          return {
            ...link,
            logo: buildPublicRawUrl(`assets/logos/${filename}`),
          };
        }
      }
      return link;
    });
  }

  const validation = validateWorkspaceState({
    registry: state.registry,
    files: resolvedFiles,
  });

  if (!validation.valid) {
    showErrorBanner(dom.errorBanner, validation.errors[0]);
    return;
  }

  dom.pushGitHubBtn.disabled = true;
  dom.pushGitHubBtn.textContent = "Pushing...";

  try {
    const result = await pushToGitHub({
      settings: settingsCheck.settings,
      registry: validation.data.registry,
      files: validation.data.files,
      deletedSlugs: state.deletedSlugs,
      uploadedLogos: Array.from(uploadMap.values()),
      expectedHeadCommitSha: state.headCommitSha,
    });

    state.registry = result.registry;
    state.files = result.files;
    state.headCommitSha = result.commitSha;
    state.pendingLogos = {};
    markPushedToGitHub();
    // Keep local files synced with resolved GitHub URLs
    await autoSaveLocally();

    showToast(
      dom.toastRegion,
      `Pushed commit ${result.commitSha.slice(0, 7)} to GitHub.`,
      "ok"
    );
  } catch (err) {
    if (err.status === 409 && err.details?.latestHeadCommitSha) {
      const overwrite = await askConfirmation({
        title: "Repository Updated Concurrently",
        message:
          "The GitHub branch has newer commits since you last pulled. Click Overwrite & Push to commit your local workspace on top of the latest branch head, or Cancel to pull from GitHub first.",
        confirmLabel: "Overwrite & Push",
      });

      if (overwrite) {
        state.headCommitSha = err.details.latestHeadCommitSha;
        dom.pushGitHubBtn.disabled = false;
        dom.pushGitHubBtn.textContent = "Push to GitHub";
        await handlePushToGitHub();
        return;
      }
    }

    showErrorBanner(dom.errorBanner, err.message);
  } finally {
    dom.pushGitHubBtn.disabled = false;
    dom.pushGitHubBtn.textContent = "Push to GitHub";
  }
}

function getSettingsFromModalInputs() {
  const rawInput = dom.repoUrlInput.value.trim();
  if (rawInput) {
    const selectedRepo = state.writableRepos.find(
      (r) => `https://github.com/${r.fullName}` === rawInput || r.fullName === rawInput
    );
    return parseGitHubRepoInput(rawInput, selectedRepo?.defaultBranch || "");
  }
  return validateRepoSettings(state.repoSettings);
}

function openSettingsModal() {
  dom.settingsFormError.classList.add("hidden");
  if (state.repoSettings.owner && state.repoSettings.repo) {
    dom.repoUrlInput.value = `https://github.com/${state.repoSettings.owner}/${state.repoSettings.repo}`;
  } else {
    dom.repoUrlInput.value = "";
  }
  renderAuthSection();
  openModal("settingsModal");
}

async function handlePullFromGitHub() {
  dom.settingsFormError.classList.add("hidden");
  const validated = getSettingsFromModalInputs();

  if (!validated.valid) {
    dom.settingsFormError.textContent = validated.error;
    dom.settingsFormError.classList.remove("hidden");
    return;
  }

  if (state.unpushedChanges) {
    const ok = await askConfirmation({
      title: "Replace Local Changes with GitHub?",
      message:
        "Pulling from GitHub will overwrite your local unpushed changes with the remote repository data.",
      confirmLabel: "Pull & Replace",
    });
    if (!ok) return;
  }

  try {
    const data = await loadFromGitHub(validated.settings);
    state.repoSettings = validated.settings;
    state.registry = data.registry;
    state.files = data.files;
    state.headCommitSha = data.headCommitSha;
    state.selectedSlug = null;
    markPushedToGitHub();
    await autoSaveLocally();
    closeModal("settingsModal");
    showToast(
      dom.toastRegion,
      data.exists
        ? `Pulled ${data.registry.categories.length} category feed(s).`
        : "Repository initialized cleanly (no categories.json yet).",
      "ok"
    );
  } catch (err) {
    dom.settingsFormError.textContent = err.message;
    dom.settingsFormError.classList.remove("hidden");
  }
}

function openFeedModal() {
  const cat = state.registry.categories.find(
    (c) => c.slug === state.selectedSlug
  );
  if (!cat) return;

  const rawUrl = buildPublicRawUrl(`data/${cat.file}`);
  dom.feedRawUrlText.textContent = rawUrl;
  dom.feedSnippetCode.textContent = `const response = await fetch(\n  ${JSON.stringify(rawUrl)}\n);\nconst data = await response.json();\n\ndata.links.forEach((link) => {\n  console.log(link.name, link.logo, link.url);\n});`;
  openModal("feedModal");
}

async function init() {
  const urlParams = new URLSearchParams(window.location.search);
  const authError = urlParams.get("auth_error");
  if (authError) {
    showErrorBanner(dom.errorBanner, authError);
    window.history.replaceState({}, "", window.location.pathname);
  }

  // Restore non-secret repository settings & unpushed metadata
  try {
    const rawMeta = localStorage.getItem(META_STORAGE_KEY);
    if (rawMeta) {
      const meta = JSON.parse(rawMeta);
      if (meta?.repoSettings) state.repoSettings = meta.repoSettings;
      if (meta?.headCommitSha) state.headCommitSha = meta.headCommitSha;
      if (Array.isArray(meta?.deletedSlugs)) state.deletedSlugs = meta.deletedSlugs;
      if (typeof meta?.unpushedChanges === "boolean") {
        state.unpushedChanges = meta.unpushedChanges;
      }
    }
  } catch {
    // Ignore storage errors
  }

  // Always load source of truth from local data/categories.json & data/categories/*.json
  try {
    const localData = await loadLocalWorkspaceData();
    state.registry = localData.registry || { version: 1, categories: [] };
    state.files = localData.files || {};
    state.localSaveStatus = "saved";
  } catch {
    state.registry = { version: 1, categories: [] };
    state.files = {};
  }

  try {
    state.auth = await fetchSessionStatus();
    if (state.auth.detectedOrigin) {
      state.detectedOrigin = state.auth.detectedOrigin;
      if (!state.repoSettings.owner || !state.repoSettings.repo) {
        state.repoSettings = state.auth.detectedOrigin;
        saveMetaToStorage();
      }
    }
  } catch {
    state.auth = {
      authenticated: false,
      user: null,
      oauthConfigured: false,
      authMode: null,
    };
  }

  if (state.auth.authenticated) {
    await loadAuthenticatedRepos();
  }

  renderAll();
}

// Event Wiring & Keyboard Shortcuts
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    ["categoryModal", "linkModal", "settingsModal", "feedModal", "confirmModal"].forEach(
      closeModal
    );
    return;
  }

  if (
    e.key === "/" &&
    document.activeElement?.tagName !== "INPUT" &&
    document.activeElement?.tagName !== "TEXTAREA"
  ) {
    e.preventDefault();
    if (state.selectedSlug) {
      dom.linkSearchInput.focus();
    } else {
      dom.categorySearchInput.focus();
    }
  }
});

document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop && backdrop.id !== "confirmModal") {
      closeModal(backdrop.id);
    }
  });
});

document.querySelectorAll("[data-close-modal]").forEach((btn) => {
  btn.addEventListener("click", () => {
    closeModal(btn.getAttribute("data-close-modal"));
  });
});

document.getElementById("brandHomeBtn").addEventListener("click", () => {
  state.activeView = "dashboard";
  state.selectedSlug = null;
  renderAll();
});

document.getElementById("openAboutBtn").addEventListener("click", () => {
  state.activeView = "about";
  renderAll();
});

document.getElementById("backFromAboutBtn").addEventListener("click", () => {
  state.activeView = "dashboard";
  renderAll();
});

document
  .getElementById("repoStatusBtn")
  .addEventListener("click", openSettingsModal);

dom.categorySearchInput.addEventListener("input", (e) => {
  state.categorySearch = e.target.value;
  renderAll();
});

dom.linkSearchInput.addEventListener("input", (e) => {
  state.linkSearch = e.target.value;
  renderAll();
});

document
  .getElementById("addCategoryBtn")
  .addEventListener("click", () => openCategoryModal(null));

document
  .getElementById("backToCategoriesBtn")
  .addEventListener("click", () => {
    state.selectedSlug = null;
    renderAll();
  });

document
  .getElementById("addLinkBtn")
  .addEventListener("click", () => openLinkModal(null));

document
  .getElementById("openSettingsBtn")
  .addEventListener("click", openSettingsModal);

dom.copyCategoryFeedBtn.addEventListener("click", async () => {
  const cat = state.registry.categories.find(
    (c) => c.slug === state.selectedSlug
  );
  if (!cat) return;
  const rawUrl = buildPublicRawUrl(`data/${cat.file}`);
  await navigator.clipboard.writeText(rawUrl);
  const original = dom.copyCategoryFeedBtn.textContent;
  dom.copyCategoryFeedBtn.textContent = "Copied!";
  setTimeout(() => {
    dom.copyCategoryFeedBtn.textContent = original;
  }, 1200);
  showToast(dom.toastRegion, "Copied category raw JSON URL.", "ok");
});

document
  .getElementById("viewFeedBtn")
  .addEventListener("click", openFeedModal);

document
  .getElementById("copyFeedUrlBtn")
  .addEventListener("click", async () => {
    await navigator.clipboard.writeText(dom.feedRawUrlText.textContent);
    showToast(dom.toastRegion, "Copied raw JSON URL to clipboard.", "ok");
  });

dom.categoryNameInput.addEventListener("input", (e) => {
  if (slugManuallyEdited) return;
  const otherSlugs = state.registry.categories
    .filter((c) => c.slug !== state.editingCategorySlug)
    .map((c) => c.slug);
  const generated = e.target.value.trim()
    ? generateUniqueSlug(e.target.value, otherSlugs)
    : "";
  dom.categorySlugInput.value = generated;
  dom.categoryFilePreview.textContent = buildPublicRawUrl(
    `data/categories/${generated || "category"}.json`
  );
});

dom.categorySlugInput.addEventListener("input", (e) => {
  slugManuallyEdited = true;
  const val = e.target.value.trim() || "category";
  dom.categoryFilePreview.textContent = buildPublicRawUrl(
    `data/categories/${val}.json`
  );
});

dom.categoryForm.addEventListener("submit", handleCategorySubmit);
dom.linkLogoInput.addEventListener("input", (e) =>
  updateLinkLogoPreview(e.target.value)
);
dom.linkLogoInput.addEventListener("blur", () => {
  if (dom.linkLogoInput.value.trim()) {
    dom.linkLogoInput.value = normalizeHttpUrl(dom.linkLogoInput.value);
    updateLinkLogoPreview(dom.linkLogoInput.value);
  }
});
dom.linkUrlInput.addEventListener("blur", () => {
  if (dom.linkUrlInput.value.trim()) {
    dom.linkUrlInput.value = normalizeHttpUrl(dom.linkUrlInput.value);
  }
});
dom.linkLogoFileInput.addEventListener("change", handleLogoFileSelected);
dom.linkForm.addEventListener("submit", handleLinkSubmit);

dom.patAuthForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  dom.settingsFormError.classList.add("hidden");
  const token = dom.patTokenInput.value.trim();
  if (!token) return;
  try {
    const res = await connectWithPat(token);
    dom.patTokenInput.value = "";
    state.auth = {
      authenticated: true,
      user: res.user,
      authMode: res.authMode,
      oauthConfigured: state.auth.oauthConfigured,
    };
    await loadAuthenticatedRepos();
    renderAll();
    showToast(dom.toastRegion, `Signed in as @${res.user.login}.`, "ok");
  } catch (err) {
    dom.settingsFormError.textContent = err.message;
    dom.settingsFormError.classList.remove("hidden");
  }
});

dom.signOutBtn.addEventListener("click", async () => {
  await logoutSession();
  state.auth = {
    authenticated: false,
    user: null,
    authMode: null,
    oauthConfigured: state.auth.oauthConfigured,
  };
  state.writableRepos = [];
  renderAll();
  showToast(dom.toastRegion, "Signed out.", "warn");
});

dom.repoSelect.addEventListener("change", (e) => {
  const fullName = e.target.value;
  const match = state.writableRepos.find((r) => r.fullName === fullName);
  if (!match) return;
  state.repoSettings = {
    owner: match.owner,
    repo: match.repo,
    branch: match.defaultBranch || "main",
  };
  dom.repoUrlInput.value = `https://github.com/${match.fullName}`;
  saveMetaToStorage();
  renderAll();
  showToast(dom.toastRegion, `Selected ${match.fullName}.`, "ok");
});

dom.repoSettingsForm.addEventListener("submit", (e) => {
  e.preventDefault();
  dom.settingsFormError.classList.add("hidden");
  const validated = getSettingsFromModalInputs();
  if (!validated.valid) {
    dom.settingsFormError.textContent = validated.error;
    dom.settingsFormError.classList.remove("hidden");
    return;
  }
  state.repoSettings = validated.settings;
  saveMetaToStorage();
  renderAll();
  closeModal("settingsModal");
  showToast(
    dom.toastRegion,
    `Connected ${validated.settings.owner}/${validated.settings.repo}.`,
    "ok"
  );
});

document.getElementById("testRepoBtn").addEventListener("click", async () => {
  dom.settingsFormError.classList.add("hidden");
  const validated = getSettingsFromModalInputs();
  if (!validated.valid) {
    dom.settingsFormError.textContent = validated.error;
    dom.settingsFormError.classList.remove("hidden");
    return;
  }
  try {
    const res = await testGitHubConnection(validated.settings);
    state.repoSettings = validated.settings;
    saveMetaToStorage();
    renderAll();
    showToast(
      dom.toastRegion,
      `Verified write access to ${res.repo.fullName}.`,
      "ok"
    );
  } catch (err) {
    dom.settingsFormError.textContent = err.message;
    dom.settingsFormError.classList.remove("hidden");
  }
});

document
  .getElementById("pullRepoBtn")
  .addEventListener("click", handlePullFromGitHub);

dom.pushGitHubBtn.addEventListener("click", handlePushToGitHub);

init();
