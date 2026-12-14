const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const { JOB_TTL_MS } = require("../config");
const { sanitizeFilename, formatSpeed } = require("../utils/filename");
const { extractYtdlpError, buildDownloadArgs } = require("./ytdlp");
const { getCachedInfo } = require("./cache");

const jobs = new Map();

function emitJobUpdate(job) {
  const payload = `data: ${JSON.stringify({
    status: job.status,
    percent: job.percent,
    speed: job.speed,
    eta: job.eta,
    filename: job.filename,
    error: job.error,
  })}\n\n`;
  for (const res of job.clients) {
    res.write(payload);
  }
}

function cleanupJob(jobId) {
  const job = jobs.get(jobId);
  if (!job) return;
  for (const res of job.clients) {
    try {
      res.end();
    } catch {
      // Ignore closed streams
    }
  }
  job.clients.clear();
  if (job.dir && fs.existsSync(job.dir)) {
    fs.rm(job.dir, { recursive: true, force: true }, () => {});
  }
  jobs.delete(jobId);
}

function findDirectProgressiveFormat(rawInfo, optionId) {
  const formats = Array.isArray(rawInfo?.formats) ? rawInfo.formats : [];
  if (!formats.length) return null;

  const isDirectHttp = (f) =>
    typeof f.url === "string" &&
    f.url.startsWith("https://") &&
    (f.protocol === "https" || f.protocol === "http") &&
    !f.url.includes(".m3u8") &&
    !f.url.includes("googlevideo.com");

  if (optionId === "audio:m4a") {
    const m4aAudio = formats
      .filter(
        (f) =>
          isDirectHttp(f) &&
          f.ext === "m4a" &&
          (!f.vcodec || f.vcodec === "none") &&
          f.acodec &&
          f.acodec !== "none"
      )
      .sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0));
    return m4aAudio[0] ? { format: m4aAudio[0], ext: "m4a" } : null;
  }

  if (optionId === "audio:mp3") return null;

  const progressiveMp4 = formats
    .filter(
      (f) =>
        isDirectHttp(f) &&
        f.ext === "mp4" &&
        f.vcodec &&
        f.vcodec !== "none" &&
        f.acodec &&
        f.acodec !== "none"
    )
    .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.tbr || 0) - (a.tbr || 0));

  if (!progressiveMp4.length) return null;

  const maxAnyHeight = Math.max(
    0,
    ...formats.map((f) => (f.vcodec && f.vcodec !== "none" ? f.height || 0 : 0))
  );

  if (optionId === "best_mp4") {
    const topProg = progressiveMp4[0];
    return (topProg.height || 0) >= maxAnyHeight - 40 ? { format: topProg, ext: "mp4" } : null;
  }

  if (optionId.startsWith("height:")) {
    const targetH = Number(optionId.split(":")[1]);
    const matching = progressiveMp4.find(
      (f) => (f.height || 0) <= targetH && (f.height || 0) >= targetH - 40
    );
    return matching ? { format: matching, ext: "mp4" } : null;
  }

  return null;
}

async function tryDirectDownload(job, directMatch, rawInfo) {
  const { format, ext } = directMatch;
  const filename = sanitizeFilename(rawInfo?.title, ext);
  const outPath = path.join(job.dir, filename);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);

  try {
    const response = await fetch(format.url, {
      headers: format.http_headers || {},
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!response.ok || !response.body) {
      throw new Error(`Direct fetch HTTP ${response.status}`);
    }

    const total = Number(response.headers.get("content-length")) || format.filesize || 0;
    let received = 0;
    const startTime = Date.now();
    let lastEmit = 0;

    const reader = response.body.getReader();
    const writer = fs.createWriteStream(outPath);

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (!writer.write(value)) {
        await new Promise((r) => writer.once("drain", r));
      }

      const now = Date.now();
      if (now - lastEmit >= 150) {
        lastEmit = now;
        const elapsedSec = Math.max(0.1, (now - startTime) / 1000);
        const speedBps = received / elapsedSec;
        job.status = "downloading";
        job.percent = total > 0 ? Math.min(99, (received / total) * 100) : 50;
        job.speed = formatSpeed(speedBps);
        job.eta = total > 0 && speedBps > 0 ? `${Math.ceil((total - received) / speedBps)}s` : "";
        emitJobUpdate(job);
      }
    }

    await new Promise((resolve, reject) => {
      writer.end(resolve);
      writer.on("error", reject);
    });

    if (received < 1024) {
      throw new Error("Downloaded stream too small");
    }

    job.filename = filename;
    job.filePath = outPath;
    job.status = "ready";
    job.percent = 100;
    job.speed = "";
    job.eta = "";
    emitJobUpdate(job);
    return true;
  } catch {
    clearTimeout(timeout);
    try {
      if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
    } catch {
      // Ignore cleanup error
    }
    return false;
  }
}

function runYtdlpDownload(job, ytdlpPath, ffmpegPath, url, optionId, infoJsonPath) {
  const outputTemplate = path.join(job.dir, "%(title).100B.%(ext)s");
  const useInfoJson = Boolean(infoJsonPath && fs.existsSync(infoJsonPath));
  const args = buildDownloadArgs(
    optionId,
    outputTemplate,
    useInfoJson ? infoJsonPath : url,
    useInfoJson,
    ffmpegPath
  );

  const child = spawn(ytdlpPath, args, { windowsHide: true });
  let stderrBuf = "";

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    const pctMatch = trimmed.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
    if (pctMatch) {
      job.status = "downloading";
      job.percent = Math.min(99, parseFloat(pctMatch[1]));
      const speedMatch = trimmed.match(/\sat\s+([^\s]+)\s/);
      const etaMatch = trimmed.match(/ETA\s+([^\s]+)/);
      job.speed = speedMatch ? speedMatch[1] : job.speed;
      job.eta = etaMatch ? etaMatch[1] : job.eta;
      emitJobUpdate(job);
      return;
    }

    if (trimmed.includes("[Merger]") || trimmed.includes("[ExtractAudio]") || trimmed.includes("[VideoRemuxer]")) {
      job.status = "merging";
      job.percent = 99;
      job.speed = "";
      job.eta = "";
      emitJobUpdate(job);
    }
  };

  let stdoutRem = "";
  child.stdout.on("data", (chunk) => {
    stdoutRem += chunk.toString();
    const parts = stdoutRem.split(/\r?\n/);
    stdoutRem = parts.pop() || "";
    parts.forEach(handleLine);
  });

  child.stderr.on("data", (chunk) => {
    const text = chunk.toString();
    stderrBuf += text;
    text.split(/\r?\n/).forEach(handleLine);
  });

  child.on("error", (err) => {
    job.status = "error";
    job.error = err.message || "Failed to execute downloader.";
    emitJobUpdate(job);
  });

  child.on("close", (code) => {
    if (stdoutRem) handleLine(stdoutRem);
    if (code !== 0) {
      if (useInfoJson) {
        runYtdlpDownload(job, ytdlpPath, ffmpegPath, url, optionId, null);
        return;
      }
      job.status = "error";
      job.error = extractYtdlpError(stderrBuf);
      emitJobUpdate(job);
      return;
    }

    try {
      const files = fs
        .readdirSync(job.dir)
        .filter((f) => !f.endsWith(".part") && !f.endsWith(".ytdl"));
      if (!files.length) {
        throw new Error("Download completed, but output file was not found.");
      }

      let chosen = files[0];
      let maxSize = -1;
      for (const f of files) {
        const stat = fs.statSync(path.join(job.dir, f));
        if (stat.size > maxSize) {
          maxSize = stat.size;
          chosen = f;
        }
      }

      job.filename = chosen;
      job.filePath = path.join(job.dir, chosen);
      job.status = "ready";
      job.percent = 100;
      job.speed = "";
      job.eta = "";
      emitJobUpdate(job);
    } catch (err) {
      job.status = "error";
      job.error = err.message;
      emitJobUpdate(job);
    }
  });
}

function createDownloadJob(url, optionId, { ytdlpPath, ffmpegPath }) {
  const jobId = crypto.randomUUID();
  const jobDir = fs.mkdtempSync(path.join(os.tmpdir(), "clipfetch-"));

  const job = {
    id: jobId,
    dir: jobDir,
    status: "starting",
    percent: 0,
    speed: "",
    eta: "",
    filename: "",
    filePath: "",
    error: "",
    clients: new Set(),
    createdAt: Date.now(),
  };
  jobs.set(jobId, job);
  setTimeout(() => cleanupJob(jobId), JOB_TTL_MS).unref();

  const cached = getCachedInfo(url);
  setImmediate(async () => {
    const directOption = cached?.payload?.options?.find((o) => o.id === optionId && o.directUrl);
    if (directOption?.directUrl) {
      const ok = await tryDirectDownload(
        job,
        { format: { url: directOption.directUrl, http_headers: {} }, ext: directOption.ext || "mp4" },
        { title: cached.payload.title }
      );
      if (ok) return;
    }
    if (cached?.rawInfo) {
      const directMatch = findDirectProgressiveFormat(cached.rawInfo, optionId);
      if (directMatch) {
        const ok = await tryDirectDownload(job, directMatch, cached.rawInfo);
        if (ok) return;
      }
    }
    runYtdlpDownload(job, ytdlpPath, ffmpegPath, url, optionId, cached?.infoJsonPath || null);
  });

  return jobId;
}

function getJob(jobId) {
  return jobs.get(jobId) || null;
}

module.exports = {
  createDownloadJob,
  getJob,
  cleanupJob,
};
