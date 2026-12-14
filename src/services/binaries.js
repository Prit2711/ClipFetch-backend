const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
const { BIN_DIR, IS_WIN, LOCAL_YTDLP_PATH } = require("../config");

let ffmpegPath = null;
try {
  const staticPath = require("ffmpeg-static");
  if (staticPath && fs.existsSync(staticPath)) {
    ffmpegPath = staticPath;
  }
} catch {
  ffmpegPath = null;
}

let ytdlpPath = fs.existsSync(LOCAL_YTDLP_PATH) ? LOCAL_YTDLP_PATH : null;
let initPromise = null;
let initError = null;

/**
 * Locates a binary on the system PATH.
 * @param {string} name
 * @returns {Promise<string|null>}
 */
function findSystemBinary(name) {
  const cmd = IS_WIN ? "where" : "which";
  return new Promise((resolve) => {
    const child = spawn(cmd, [name], { windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d.toString();
    });
    child.on("error", () => resolve(null));
    child.on("close", (code) => {
      if (code === 0 && out.trim()) {
        resolve(out.trim().split(/\r?\n/)[0].trim());
      } else {
        resolve(null);
      }
    });
  });
}

/**
 * Ensures yt-dlp and ffmpeg binaries are available locally, downloading yt-dlp if missing.
 * @returns {Promise<{ytdlpPath: string, ffmpegPath: string|null}>}
 */
async function ensureBinaries() {
  if (!ffmpegPath) {
    try {
      const staticPath = require("ffmpeg-static");
      if (staticPath && fs.existsSync(staticPath)) {
        ffmpegPath = staticPath;
      }
    } catch {
      // Ignore if not installed yet
    }
    if (!ffmpegPath) {
      ffmpegPath = await findSystemBinary("ffmpeg");
    }
    if (!ffmpegPath) {
      try {
        const installScript = require.resolve("ffmpeg-static/install");
        await new Promise((resolve) => {
          const child = spawn(process.execPath, [installScript], {
            cwd: path.dirname(installScript),
            windowsHide: true,
          });
          child.on("error", resolve);
          child.on("close", resolve);
        });
        const staticPath = require("ffmpeg-static");
        if (staticPath && fs.existsSync(staticPath)) {
          ffmpegPath = staticPath;
        }
      } catch {
        // Non-fatal: yt-dlp still works for single-stream MP4s without ffmpeg
      }
    }
  }

  if (ytdlpPath && fs.existsSync(ytdlpPath)) {
    try {
      const stat = fs.statSync(ytdlpPath);
      if (stat.size > 1024 * 1024) {
        return { ytdlpPath, ffmpegPath };
      }
      // Remove corrupted/partial binary so it can be re-downloaded cleanly
      if (ytdlpPath === LOCAL_YTDLP_PATH) {
        fs.unlinkSync(ytdlpPath);
      }
      ytdlpPath = null;
    } catch {
      ytdlpPath = null;
    }
  }

  if (initPromise) {
    await initPromise;
    return { ytdlpPath, ffmpegPath };
  }

  initPromise = (async () => {
    initError = null;
    try {
      const sysYtdlp = await findSystemBinary("yt-dlp");
      if (sysYtdlp) {
        ytdlpPath = sysYtdlp;
        return ytdlpPath;
      }

      fs.mkdirSync(BIN_DIR, { recursive: true });
      const downloadUrl = IS_WIN
        ? "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
        : process.platform === "darwin"
        ? "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos"
        : "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp";

      console.log(`Downloading yt-dlp binary from ${downloadUrl}...`);
      const response = await fetch(downloadUrl, { redirect: "follow" });
      if (!response.ok || !response.body) {
        throw new Error(`Failed to download yt-dlp (HTTP ${response.status})`);
      }

      const tmpPath = `${LOCAL_YTDLP_PATH}.tmp`;
      const fileStream = fs.createWriteStream(tmpPath);
      await pipeline(Readable.fromWeb(response.body), fileStream);
      if (!IS_WIN) {
        fs.chmodSync(tmpPath, 0o755);
      }
      fs.renameSync(tmpPath, LOCAL_YTDLP_PATH);
      ytdlpPath = LOCAL_YTDLP_PATH;
      console.log(`yt-dlp ready at ${ytdlpPath}`);
      return ytdlpPath;
    } catch (err) {
      initError = err.message || "Failed to initialize yt-dlp";
      throw err;
    } finally {
      initPromise = null;
    }
  })();

  await initPromise;
  return { ytdlpPath, ffmpegPath };
}

function getBinaryStatus() {
  return {
    ytdlpReady: Boolean(ytdlpPath && fs.existsSync(ytdlpPath)),
    ffmpegReady: Boolean(ffmpegPath && fs.existsSync(ffmpegPath)),
    ytdlpPath,
    ffmpegPath,
    initError,
  };
}

module.exports = {
  ensureBinaries,
  getBinaryStatus,
};
