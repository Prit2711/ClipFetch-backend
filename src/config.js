const path = require("path");

const BACKEND_ROOT = path.resolve(__dirname, "..");
const PROJECT_ROOT = path.resolve(BACKEND_ROOT, "..");
const FRONTEND_DIR = path.join(PROJECT_ROOT, "frontend");
const BIN_DIR = path.join(BACKEND_ROOT, "bin");
const IS_WIN = process.platform === "win32";

module.exports = {
  PORT: Number(process.env.PORT) || 3000,
  BACKEND_ROOT,
  PROJECT_ROOT,
  FRONTEND_DIR,
  BIN_DIR,
  IS_WIN,
  YTDLP_FILENAME: IS_WIN ? "yt-dlp.exe" : "yt-dlp",
  LOCAL_YTDLP_PATH: path.join(BIN_DIR, IS_WIN ? "yt-dlp.exe" : "yt-dlp"),
  SOURCE_ZIP_PATH: path.join(PROJECT_ROOT, "..", "video-image-download.zip"),
  INFO_CACHE_TTL_MS: 10 * 60 * 1000,
  INFO_CACHE_MAX: 50,
  MEDIA_TOKEN_TTL_MS: 30 * 60 * 1000,
  JOB_TTL_MS: 30 * 60 * 1000,
  BROWSER_HEADERS: {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
  },
  CRAWLER_HEADERS: {
    "User-Agent": "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
  },
};
