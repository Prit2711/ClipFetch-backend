const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { INFO_CACHE_MAX, INFO_CACHE_TTL_MS, MEDIA_TOKEN_TTL_MS } = require("../config");
const { isPrivateOrLoopbackHost } = require("../utils/url");
const { guessImageExt, sanitizeFilename } = require("../utils/filename");

const infoCache = new Map();
const inFlightInfo = new Map();
const mediaTokens = new Map();

function removeCacheEntry(url, entry) {
  if (entry?.infoJsonPath) {
    fs.unlink(entry.infoJsonPath, () => {});
  }
  infoCache.delete(url);
}

function getCachedInfo(url) {
  const entry = infoCache.get(url);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    removeCacheEntry(url, entry);
    return null;
  }
  return entry;
}

function setCachedInfo(url, payload, rawInfo, rawJsonText) {
  const existing = infoCache.get(url);
  if (existing) {
    removeCacheEntry(url, existing);
  }
  if (infoCache.size >= INFO_CACHE_MAX) {
    const oldestKey = infoCache.keys().next().value;
    if (oldestKey) {
      removeCacheEntry(oldestKey, infoCache.get(oldestKey));
    }
  }

  let infoJsonPath = "";
  if (rawJsonText) {
    try {
      const hash = crypto.createHash("sha1").update(url).digest("hex").slice(0, 12);
      infoJsonPath = path.join(os.tmpdir(), `clipfetch-info-${hash}-${Date.now()}.json`);
      fs.writeFileSync(infoJsonPath, rawJsonText);
    } catch {
      infoJsonPath = "";
    }
  }

  const entry = {
    payload,
    rawInfo,
    infoJsonPath,
    expiresAt: Date.now() + INFO_CACHE_TTL_MS,
  };
  infoCache.set(url, entry);
  return entry;
}

function registerMediaToken(targetUrl, filename, referer = "") {
  try {
    const parsed = new URL(targetUrl);
    if (isPrivateOrLoopbackHost(parsed.hostname)) return null;
  } catch {
    return null;
  }
  const token = crypto.randomBytes(16).toString("hex");
  mediaTokens.set(token, {
    url: targetUrl,
    filename,
    referer,
    expiresAt: Date.now() + MEDIA_TOKEN_TTL_MS,
  });
  setTimeout(() => mediaTokens.delete(token), MEDIA_TOKEN_TTL_MS).unref();
  return token;
}

function getMediaToken(token) {
  const item = mediaTokens.get(token);
  if (!item || Date.now() > item.expiresAt) {
    mediaTokens.delete(token);
    return null;
  }
  return item;
}

/**
 * Deduplicates extracted image URLs and assigns secure proxy download tokens.
 * @param {Array<{url: string, ext?: string, label?: string}>} images
 * @param {string} title
 * @param {string} referer
 */
function attachDownloadTokens(images, title, referer) {
  const seen = new Set();
  const result = [];
  let idx = 1;
  for (const img of images) {
    if (!img?.url || seen.has(img.url)) continue;
    seen.add(img.url);
    const ext = img.ext || guessImageExt(img.url);
    const suffix = images.length > 1 ? `_${idx}` : "";
    const filename = sanitizeFilename(`${title || "image"}${suffix}`, ext);
    const token = registerMediaToken(img.url, filename, referer);
    if (!token) continue;
    result.push({
      id: `img_${idx}`,
      label: img.label || (images.length > 1 ? `Image ${idx}` : "Original Image"),
      ext: ext.toUpperCase(),
      previewUrl: `/api/media/${token}?inline=1`,
      downloadUrl: `/api/media/${token}`,
      sourceUrl: img.url,
      filename,
    });
    idx += 1;
  }
  return result;
}

module.exports = {
  getCachedInfo,
  setCachedInfo,
  inFlightInfo,
  getMediaToken,
  attachDownloadTokens,
};
