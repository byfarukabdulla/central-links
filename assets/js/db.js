const DB_NAME = "central_links_db";
const DB_VERSION = 1;
const STORE_SETTINGS = "settings";
const STORE_WORKSPACE = "workspace";

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this browser."));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
        db.createObjectStore(STORE_SETTINGS);
      }
      if (!db.objectStoreNames.contains(STORE_WORKSPACE)) {
        db.createObjectStore(STORE_WORKSPACE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(storeName, key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(storeName, key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadRepoConfigFromDb() {
  try {
    return await idbGet(STORE_SETTINGS, "repo_config");
  } catch {
    return null;
  }
}

export async function saveRepoConfigToDb(config) {
  try {
    await idbSet(STORE_SETTINGS, "repo_config", config);
  } catch {
    // Ignore IndexedDB errors in restricted contexts
  }
}

export async function loadWorkspaceMetaFromDb() {
  try {
    return await idbGet(STORE_SETTINGS, "workspace_meta");
  } catch {
    return null;
  }
}

export async function saveWorkspaceMetaToDb(meta) {
  try {
    await idbSet(STORE_SETTINGS, "workspace_meta", meta);
  } catch {
    // Ignore IndexedDB errors
  }
}

export async function loadWorkspaceSnapshotFromDb() {
  try {
    return await idbGet(STORE_WORKSPACE, "snapshot");
  } catch {
    return null;
  }
}

export async function saveWorkspaceSnapshotToDb(snapshot) {
  try {
    await idbSet(STORE_WORKSPACE, "snapshot", snapshot);
  } catch {
    // Ignore IndexedDB errors
  }
}
