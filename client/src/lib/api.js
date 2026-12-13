const BASE = "/api";

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/**
 * Small fetch wrapper. Always sends the session cookie and JSON bodies.
 * Throws ApiError with the server's human-readable message.
 */
export async function api(path, { method = "GET", body, signal } = {}) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      credentials: "same-origin",
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError("Can't reach the server. Check your connection and try again.", 0);
  }

  if (response.status === 204) return null;

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    if (response.status === 401) {
      window.dispatchEvent(new Event("margin:unauthorized"));
    }
    throw new ApiError(data?.error || "Something went wrong. Try again.", response.status);
  }

  return data;
}

/** Uploads one image for a document and returns its server metadata. */
export async function uploadDocumentImage(documentId, file) {
  return postRawFile(
    `/documents/${documentId}/images`,
    file,
    "Couldn't upload that image.",
  );
}

/** Uploads the signed-in user's profile picture and returns the updated user. */
export async function uploadAvatar(file) {
  return postRawFile("/auth/avatar", file, "Couldn't upload that picture.");
}

/**
 * Posts a raw file body — the shared shape of the two upload endpoints. The
 * server reads the magic bytes, so the declared type only travels along.
 */
async function postRawFile(path, file, fallbackMessage) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": file.type || "application/octet-stream" },
      body: file,
    });
  } catch {
    throw new ApiError("Can't reach the server. Check your connection and try again.", 0);
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    if (response.status === 401) {
      window.dispatchEvent(new Event("margin:unauthorized"));
    }
    throw new ApiError(data?.error || fallbackMessage, response.status);
  }

  return data;
}
