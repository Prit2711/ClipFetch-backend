const net = require("net");

/**
 * Checks whether a hostname resolves to a loopback or private network literal.
 * @param {string} hostname
 * @returns {boolean}
 */
function isPrivateOrLoopbackHost(hostname) {
  const h = hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) {
    return true;
  }
  const ipVersion = net.isIP(h);
  if (!ipVersion) return false;

  if (ipVersion === 4) {
    const [a, b] = h.split(".").map(Number);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
  }

  if (ipVersion === 6) {
    if (h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) {
      return true;
    }
  }
  return false;
}

/**
 * Normalizes and validates an external HTTP(S) media URL.
 * @param {string} rawUrl
 * @returns {string}
 */
function validateMediaUrl(rawUrl) {
  if (typeof rawUrl !== "string") {
    throw new Error("Please enter a valid URL.");
  }
  let trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new Error("URL is empty or too long.");
  }
  if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid URL format. Include https:// or http://");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are supported.");
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error("Local or private network URLs are not allowed.");
  }
  return parsed.toString();
}

/**
 * Performs fetch with an explicit timeout and redirect following.
 * @param {string} url
 * @param {RequestInit} options
 * @param {number} timeoutMs
 * @returns {Promise<Response>}
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal, redirect: "follow" });
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  isPrivateOrLoopbackHost,
  validateMediaUrl,
  fetchWithTimeout,
};
