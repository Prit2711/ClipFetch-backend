const express = require("express");
const fs = require("fs");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
const { BROWSER_HEADERS, PROJECT_ROOT, SOURCE_ZIP_PATH } = require("../config");
const { validateMediaUrl, fetchWithTimeout } = require("../utils/url");
const { guessImageExt } = require("../utils/filename");
const { buildProjectZipBuffer } = require("../utils/zip");
const { ensureBinaries, getBinaryStatus } = require("../services/binaries");
const { getMediaToken } = require("../services/cache");
const { resolveMediaInfo } = require("../services/mediaResolver");
const { createDownloadJob, getJob, cleanupJob } = require("../services/downloadJobs");

const router = express.Router();

router.get("/health", async (_req, res) => {
  try {
    await ensureBinaries();
    const status = getBinaryStatus();
    res.json({
      ok: true,
      ytdlpReady: status.ytdlpReady,
      ffmpegReady: status.ffmpegReady,
    });
  } catch (err) {
    const status = getBinaryStatus();
    res.status(500).json({
      ok: false,
      ytdlpReady: false,
      ffmpegReady: status.ffmpegReady,
      error: status.initError || err.message,
    });
  }
});

router.get("/source-zip", (_req, res) => {
  try {
    const zipBuffer = buildProjectZipBuffer(PROJECT_ROOT, "video-image-download");
    try {
      fs.writeFileSync(SOURCE_ZIP_PATH, zipBuffer);
    } catch {
      // Non-fatal if external path isn't writable
    }
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", 'attachment; filename="video-image-download.zip"');
    res.setHeader("Content-Length", String(zipBuffer.length));
    res.send(zipBuffer);
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to generate ZIP archive." });
  }
});

router.post("/info", async (req, res) => {
  try {
    const url = validateMediaUrl(req.body?.url);
    console.log(`[info] Analyzing: ${url}`);
    const { payload, fromCache } = await resolveMediaInfo(url);
    res.json({ ...payload, cached: fromCache });
  } catch (err) {
    console.error(`[info-error] ${req.body?.url}: ${err.message}`);
    res.status(400).json({ error: err.message || "Failed to analyze link." });
  }
});

router.get("/media/:token", async (req, res) => {
  const item = getMediaToken(req.params.token);
  if (!item) {
    res.status(404).json({ error: "Image link expired. Please fetch the post again." });
    return;
  }

  try {
    const headers = {
      "User-Agent": BROWSER_HEADERS["User-Agent"],
      Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    };
    if (item.referer) {
      headers.Referer = item.referer;
    }

    const upstream = await fetchWithTimeout(item.url, { headers }, 20000);
    if (!upstream.ok || !upstream.body) {
      res.status(502).json({ error: `Failed to download image (HTTP ${upstream.status}).` });
      return;
    }

    const ct = upstream.headers.get("content-type") || "application/octet-stream";
    const realExt = guessImageExt(item.url, ct);
    const baseName = item.filename.replace(/\.[a-z0-9]+$/i, "");
    const finalName = `${baseName}.${realExt}`;

    res.setHeader("Content-Type", ct);
    if (!req.query.inline) {
      res.setHeader("Content-Disposition", `attachment; filename="${finalName}"`);
    } else {
      res.setHeader("Cache-Control", "public, max-age=600");
    }

    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({ error: err.message || "Image download failed." });
    }
  }
});

router.post("/jobs", async (req, res) => {
  try {
    const url = validateMediaUrl(req.body?.url);
    const optionId = String(req.body?.optionId || "best_mp4");
    const binaries = await ensureBinaries();
    const jobId = createDownloadJob(url, optionId, binaries);
    res.json({ jobId });
  } catch (err) {
    res.status(400).json({ error: err.message || "Could not start download job." });
  }
});

router.get("/jobs/:jobId/events", (req, res) => {
  const job = getJob(req.params.jobId);
  if (!job) {
    res.status(404).json({ error: "Job not found." });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  job.clients.add(res);
  res.write(
    `data: ${JSON.stringify({
      status: job.status,
      percent: job.percent,
      speed: job.speed,
      eta: job.eta,
      filename: job.filename,
      error: job.error,
    })}\n\n`
  );

  req.on("close", () => {
    job.clients.delete(res);
  });
});

router.get("/jobs/:jobId/file", (req, res) => {
  const job = getJob(req.params.jobId);
  if (!job || job.status !== "ready" || !job.filePath || !fs.existsSync(job.filePath)) {
    res.status(404).json({ error: "File not ready or expired." });
    return;
  }

  res.download(job.filePath, job.filename, (err) => {
    if (err && !res.headersSent) {
      res.status(500).json({ error: "Failed to stream file." });
    }
    setTimeout(() => cleanupJob(job.id), 60 * 1000).unref();
  });
});

module.exports = router;
