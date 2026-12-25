async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || `Request failed (${response.status}).`);
    error.status = response.status;
    error.details = data;
    throw error;
  }
  return data;
}

export function fetchSessionStatus() {
  return requestJson("/api/auth/session");
}

export function fetchWritableRepos() {
  return requestJson("/api/github/repos");
}

export function connectWithPat(token) {
  return requestJson("/api/auth/pat", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export function logoutSession() {
  return requestJson("/api/auth/logout", { method: "POST" });
}

export function testGitHubConnection(settings) {
  return requestJson("/api/github/test", {
    method: "POST",
    body: JSON.stringify(settings),
  });
}

export function loadFromGitHub(settings) {
  return requestJson("/api/github/load", {
    method: "POST",
    body: JSON.stringify(settings),
  });
}

export function pushToGitHub(payload) {
  return requestJson("/api/github/push", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function loadLocalWorkspaceData() {
  return requestJson("/api/local-data");
}

export function saveLocalWorkspaceData(payload) {
  return requestJson("/api/local-save", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
