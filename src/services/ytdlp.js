const path = require("path");
const { spawn } = require("child_process");

function extractYtdlpError(stderr) {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const errLines = lines.filter((l) => l.startsWith("ERROR:"));
  if (errLines.length) {
    return errLines[errLines.length - 1].replace(/^ERROR:\s*/, "");
  }
  return lines[lines.length - 1] || "Could not process this URL.";
}

function estimateSizeForHeight(formats, targetHeight) {
  let bestVideo = 0;
  let bestAudio = 0;
  for (const f of formats) {
    const size = f.filesize || f.filesize_approx || 0;
    if (!size) continue;
    if (f.vcodec && f.vcodec !== "none" && f.height && f.height <= targetHeight) {
      if (f.height === targetHeight || bestVideo === 0) {
        bestVideo = Math.max(bestVideo, size);
      }
    }
    if ((!f.vcodec || f.vcodec === "none") && f.acodec && f.acodec !== "none") {
      bestAudio = Math.max(bestAudio, size);
    }
  }
  return bestVideo ? bestVideo + bestAudio : 0;
}

/**
 * Builds deduplicated downloadable video/audio options from yt-dlp metadata.
 * @param {object} info
 * @param {string|null} ffmpegPath
 */
function buildFormatOptions(info, ffmpegPath) {
  const formats = Array.isArray(info.formats) ? info.formats : [];
  const heightsSet = new Set();
  for (const f of formats) {
    if (f.vcodec && f.vcodec !== "none" && typeof f.height === "number" && f.height >= 144) {
      heightsSet.add(f.height);
    }
  }

  const standardHeights = [2160, 1440, 1080, 720, 480, 360];
  const availableHeights = standardHeights.filter((h) =>
    Array.from(heightsSet).some((actual) => actual >= h - 40 && actual <= h + 40)
  );

  const maxActualHeight = heightsSet.size ? Math.max(...heightsSet) : 0;
  const bestBadge = maxActualHeight >= 2160 ? "4K" : maxActualHeight ? `${maxActualHeight}p` : "Best";

  const options = [
    {
      id: "best_mp4",
      label: "Best Quality (MP4)",
      badge: bestBadge,
      type: "video",
      ext: "mp4",
      filesize: maxActualHeight ? estimateSizeForHeight(formats, maxActualHeight) : 0,
    },
  ];

  const heightLabels = {
    2160: "4K Ultra HD (MP4)",
    1440: "2K QHD (MP4)",
    1080: "1080p Full HD (MP4)",
    720: "720p HD (MP4)",
    480: "480p SD (MP4)",
    360: "360p Fast (MP4)",
  };

  for (const h of availableHeights) {
    options.push({
      id: `height:${h}`,
      label: heightLabels[h] || `${h}p (MP4)`,
      badge: h === 2160 ? "4K" : `${h}p`,
      type: "video",
      ext: "mp4",
      filesize: estimateSizeForHeight(formats, h),
    });
  }

  let bestAudioSize = 0;
  for (const f of formats) {
    if ((!f.vcodec || f.vcodec === "none") && f.acodec && f.acodec !== "none") {
      bestAudioSize = Math.max(bestAudioSize, f.filesize || f.filesize_approx || 0);
    }
  }

  if (ffmpegPath) {
    options.push({
      id: "audio:mp3",
      label: "Audio Only (MP3)",
      badge: "MP3",
      type: "audio",
      ext: "mp3",
      filesize: bestAudioSize,
    });
  }

  options.push({
    id: "audio:m4a",
    label: "Audio Only (M4A)",
    badge: "M4A",
    type: "audio",
    ext: "m4a",
    filesize: bestAudioSize,
  });

  return options;
}

/**
 * Runs yt-dlp in metadata-only mode using IPv4 + Node JS runtime for fast extraction.
 * @param {string} binary
 * @param {string} url
 */
function runYtdlpJson(binary, url) {
  return new Promise((resolve, reject) => {
    const args = [
      "--dump-single-json",
      "--no-playlist",
      "--no-warnings",
      "--skip-download",
      "--ignore-config",
      "--no-check-formats",
      "-4",
      "--socket-timeout",
      "10",
      "--js-runtimes",
      `node:${process.execPath}`,
      url,
    ];
    const child = spawn(binary, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error("Timed out while analyzing the link."));
      }
    }, 60000);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (code !== 0) {
        reject(new Error(extractYtdlpError(stderr)));
        return;
      }
      try {
        resolve({ parsed: JSON.parse(stdout), rawText: stdout });
      } catch {
        reject(new Error("Received invalid metadata from extractor."));
      }
    });
  });
}

/**
 * Builds yt-dlp CLI arguments for concurrent multi-fragment downloading and optional ffmpeg merging.
 */
function buildDownloadArgs(optionId, outputTemplate, sourceTarget, useInfoJson, ffmpegPath) {
  const args = [
    "--no-playlist",
    "--newline",
    "--progress",
    "--restrict-filenames",
    "--no-mtime",
    "--ignore-config",
    "--no-check-formats",
    "-4",
    "--socket-timeout",
    "10",
    "-N",
    "8",
    "--http-chunk-size",
    "10M",
    "--js-runtimes",
    `node:${process.execPath}`,
    "-o",
    outputTemplate,
  ];

  if (ffmpegPath) {
    args.push("--ffmpeg-location", path.dirname(ffmpegPath));
  }

  if (optionId === "audio:mp3") {
    args.push("-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0");
  } else if (optionId === "audio:m4a") {
    if (ffmpegPath) {
      args.push("-f", "ba/b", "-x", "--audio-format", "m4a", "--audio-quality", "0");
    } else {
      args.push("-f", "ba[ext=m4a]/ba/b");
    }
  } else if (optionId.startsWith("height:")) {
    const height = Number(optionId.split(":")[1]);
    if (!Number.isFinite(height) || height < 144 || height > 4320) {
      throw new Error("Invalid video resolution selected.");
    }
    if (ffmpegPath) {
      args.push(
        "-f",
        `bv*[height<=${height}][ext=mp4]+ba[ext=m4a]/bv*[height<=${height}]+ba/b[height<=${height}]/b`,
        "--merge-output-format",
        "mp4"
      );
    } else {
      args.push("-f", `b[height<=${height}][ext=mp4]/b[height<=${height}]/b`);
    }
  } else {
    if (ffmpegPath) {
      args.push(
        "-f",
        "bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b[ext=mp4]/b",
        "--merge-output-format",
        "mp4"
      );
    } else {
      args.push("-f", "b[ext=mp4]/b");
    }
  }

  if (useInfoJson) {
    args.push("--load-info-json", sourceTarget);
  } else {
    args.push(sourceTarget);
  }

  return args;
}

module.exports = {
  extractYtdlpError,
  buildFormatOptions,
  runYtdlpJson,
  buildDownloadArgs,
};
