/**
 * Sanitizes a media title into a safe cross-platform filename.
 * @param {string} name
 * @param {string} ext
 * @returns {string}
 */
function sanitizeFilename(name, ext) {
  const base = String(name || "media")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 96);
  return `${base || "media"}.${ext}`;
}

/**
 * Determines the best image extension from Content-Type or URL pathname.
 * @param {string} url
 * @param {string} contentType
 * @returns {string}
 */
function guessImageExt(url, contentType = "") {
  const ct = contentType.toLowerCase();
  if (ct.includes("image/png")) return "png";
  if (ct.includes("image/webp")) return "webp";
  if (ct.includes("image/gif")) return "gif";
  if (ct.includes("image/avif")) return "avif";
  if (ct.includes("image/jpeg") || ct.includes("image/jpg")) return "jpg";

  try {
    const pathname = new URL(url).pathname.toLowerCase();
    const match = pathname.match(/\.(jpg|jpeg|png|webp|gif|avif)(?:$|\?)/);
    if (match) return match[1] === "jpeg" ? "jpg" : match[1];
  } catch {
    // Ignore malformed URLs
  }
  return "jpg";
}

/**
 * Formats seconds into HH:MM:SS or M:SS.
 * @param {number|string} seconds
 * @returns {string}
 */
function formatDuration(seconds) {
  if (!seconds || Number.isNaN(Number(seconds))) return "";
  const total = Math.floor(Number(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/**
 * Formats byte throughput into human-readable speed strings.
 * @param {number} bytesPerSec
 * @returns {string}
 */
function formatSpeed(bytesPerSec) {
  if (!bytesPerSec || !Number.isFinite(bytesPerSec)) return "";
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MiB/s`;
  }
  return `${(bytesPerSec / 1024).toFixed(0)} KiB/s`;
}

module.exports = {
  sanitizeFilename,
  guessImageExt,
  formatDuration,
  formatSpeed,
};
