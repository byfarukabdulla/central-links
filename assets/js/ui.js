export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

export function clearChildren(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

export function showErrorBanner(bannerEl, message) {
  clearChildren(bannerEl);
  const textSpan = el("span", "", message);
  const dismissBtn = el("button", "btn btn-secondary btn-sm", "Dismiss");
  dismissBtn.type = "button";
  dismissBtn.addEventListener("click", () => {
    bannerEl.classList.add("hidden");
  });
  bannerEl.append(textSpan, dismissBtn);
  bannerEl.classList.remove("hidden");
}

export function showToast(regionEl, message, type = "ok") {
  const toast = el("div", `toast toast-${type}`);
  toast.append(el("span", "", message));
  const closeBtn = el("button", "btn btn-secondary btn-sm", "OK");
  closeBtn.type = "button";
  const remove = () => toast.remove();
  closeBtn.addEventListener("click", remove);
  toast.append(closeBtn);
  regionEl.append(toast);
  setTimeout(remove, 3600);
}

export function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.classList.remove("hidden");
}

export function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.classList.add("hidden");
}

export function renderCategoriesList(
  container,
  categories,
  filesBySlug,
  handlers
) {
  clearChildren(container);

  if (categories.length === 0) {
    const empty = el("div", "empty-state");
    empty.append(
      el("h3", "", "NO CATEGORIES YET"),
      el(
        "p",
        "",
        "Create your first dynamic category to generate an independent JSON feed."
      )
    );
    const btn = el("button", "btn btn-primary", "+ Add Category");
    btn.type = "button";
    btn.addEventListener("click", handlers.onAddCategory);
    empty.append(btn);
    container.append(empty);
    return;
  }

  for (const cat of categories) {
    const catFile = filesBySlug[cat.slug];
    const linkCount = Array.isArray(catFile?.links) ? catFile.links.length : 0;

    const card = el("article", "category-card");
    card.addEventListener("click", () => handlers.onOpen(cat));

    const top = el("div", "category-card-top");
    top.append(
      el("h3", "category-name", cat.name),
      el(
        "span",
        "count-pill",
        `${linkCount} ${linkCount === 1 ? "LINK" : "LINKS"}`
      )
    );

    const meta = el("div", "category-meta");
    const feedUrl = handlers.getFeedUrl(cat);
    const feedLink = el("a", "code-pill feed-link", feedUrl);
    feedLink.href = feedUrl;
    feedLink.target = "_blank";
    feedLink.rel = "noopener noreferrer";
    feedLink.title = "Open JSON feed";
    feedLink.addEventListener("click", (e) => e.stopPropagation());
    meta.append(feedLink);

    const actions = el("div", "card-actions");

    const openBtn = el("button", "btn btn-primary btn-sm btn-open", "Open ->");
    openBtn.type = "button";
    openBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onOpen(cat);
    });

    const copyBtn = el("button", "btn btn-secondary btn-sm", "Copy URL");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onCopyUrl(cat, copyBtn);
    });

    const editBtn = el("button", "btn btn-secondary btn-sm", "Edit");
    editBtn.type = "button";
    editBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onEdit(cat);
    });

    const delBtn = el("button", "btn btn-danger btn-sm", "Delete");
    delBtn.type = "button";
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      handlers.onDelete(cat);
    });

    actions.append(openBtn, copyBtn, editBtn, delBtn);
    card.append(top, meta, actions);
    container.append(card);
  }
}

export function renderLinksList(
  container,
  links,
  resolveLogoPreviewSrc,
  handlers
) {
  clearChildren(container);

  if (links.length === 0) {
    const empty = el("div", "empty-state");
    empty.append(
      el("h3", "", "NO LINKS IN THIS CATEGORY"),
      el(
        "p",
        "",
        "Click Add New to add a link with Name, Logo, and Destination URL."
      )
    );
    const btn = el("button", "btn btn-primary", "+ Add New");
    btn.type = "button";
    btn.addEventListener("click", handlers.onAddLink);
    empty.append(btn);
    container.append(empty);
    return;
  }

  let dragFromIndex = null;

  links.forEach((link, index) => {
    const card = el("article", "link-card");
    card.draggable = links.length > 1;
    card.dataset.index = String(index);

    card.addEventListener("dragstart", () => {
      dragFromIndex = index;
      card.classList.add("dragging");
    });

    card.addEventListener("dragend", () => {
      card.classList.remove("dragging");
      dragFromIndex = null;
    });

    card.addEventListener("dragover", (e) => {
      e.preventDefault();
    });

    card.addEventListener("drop", (e) => {
      e.preventDefault();
      if (dragFromIndex !== null && dragFromIndex !== index) {
        handlers.onMove(dragFromIndex, index);
      }
    });

    const main = el("div", "link-main");
    if (links.length > 1) {
      main.append(el("span", "drag-grip", "::"));
    }

    const previewSrc = resolveLogoPreviewSrc(link.logo);
    if (previewSrc) {
      const img = document.createElement("img");
      img.className = "link-logo-thumb";
      img.src = previewSrc;
      img.alt = `${link.name} logo`;
      img.addEventListener("error", () => {
        const fallback = el("div", "link-logo-fallback", "IMG");
        img.replaceWith(fallback);
      });
      main.append(img);
    } else {
      main.append(el("div", "link-logo-fallback", "IMG"));
    }

    const textWrap = el("div", "link-text");
    const titleRow = el("div", "link-title-row");
    titleRow.append(
      el("span", "link-name", link.name),
      el("code", "code-pill", link.id)
    );

    const urlAnchor = el("a", "link-url-link", link.url);
    urlAnchor.href = link.url;
    urlAnchor.target = "_blank";
    urlAnchor.rel = "noopener noreferrer";

    textWrap.append(titleRow, urlAnchor);
    main.append(textWrap);

    const actions = el("div", "link-actions");

    const upBtn = el("button", "btn btn-secondary btn-sm", "Up");
    upBtn.type = "button";
    upBtn.disabled = index === 0;
    upBtn.addEventListener("click", () => handlers.onMove(index, index - 1));

    const downBtn = el("button", "btn btn-secondary btn-sm", "Down");
    downBtn.type = "button";
    downBtn.disabled = index === links.length - 1;
    downBtn.addEventListener("click", () => handlers.onMove(index, index + 1));

    const editBtn = el("button", "btn btn-secondary btn-sm", "Edit");
    editBtn.type = "button";
    editBtn.addEventListener("click", () => handlers.onEdit(index));

    const delBtn = el("button", "btn btn-danger btn-sm", "Delete");
    delBtn.type = "button";
    delBtn.addEventListener("click", () => handlers.onDelete(index));

    actions.append(upBtn, downBtn, editBtn, delBtn);
    card.append(main, actions);
    container.append(card);
  });
}
