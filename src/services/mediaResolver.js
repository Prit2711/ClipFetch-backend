const { formatDuration } = require("../utils/filename");
const { ensureBinaries } = require("./binaries");
const { getCachedInfo, setCachedInfo, inFlightInfo, attachDownloadTokens } = require("./cache");
const { runYtdlpJson, buildFormatOptions } = require("./ytdlp");
const {
  looksLikeDirectImageUrl,
  extractDirectImage,
  extractTwitterPost,
  extractPostAndImages,
} = require("./postExtractor");

function isKnownVideoOnlyUrl(url) {
  return (
    /(?:youtube\.com\/(?:watch|shorts\/|live\/)|youtu\.be\/)/i.test(url) ||
    /(?:vimeo\.com\/\d+|twitch\.tv\/|tiktok\.com\/.*\/video\/|dailymotion\.com\/video\/|soundcloud\.com\/)/i.test(url)
  );
}

function isKnownImagePostOnlyUrl(url) {
  return (
    /youtube\.com\/(?:post\/|channel\/[^/]+\/community|@[^/]+\/community)/i.test(url) ||
    /(?:pinterest\.|pin\.it\/)/i.test(url) ||
    /reddit\.com\/gallery\//i.test(url)
  );
}

function buildVideoPayload(info, rawUrl, ffmpegPath, extraImages = null, fallbackMeta = null) {
  const options = buildFormatOptions(info, ffmpegPath);
  const thumbUrl =
    info.thumbnail || (Array.isArray(info.thumbnails) && info.thumbnails.at(-1)?.url) || "";
  const images =
    extraImages && extraImages.length
      ? extraImages
      : thumbUrl
      ? attachDownloadTokens(
          [{ url: thumbUrl, label: "Cover / Thumbnail Image" }],
          info.title || "thumbnail",
          info.webpage_url || rawUrl
        )
      : [];

  return {
    kind: "video",
    title: info.title || fallbackMeta?.title || "Untitled Video",
    thumbnail: thumbUrl || images[0]?.previewUrl || "",
    duration: info.duration || 0,
    durationText: formatDuration(info.duration),
    uploader: info.uploader || info.channel || fallbackMeta?.uploader || "",
    platform: info.extractor_key || info.extractor || "Web Video",
    webpageUrl: info.webpage_url || rawUrl,
    options,
    images,
  };
}

/**
 * Resolves metadata, downloadable video/audio formats, and post/cover images for any URL.
 * Uses in-memory TTL caching and in-flight request deduplication.
 * @param {string} url
 */
async function resolveMediaInfo(url) {
  const cached = getCachedInfo(url);
  if (cached) {
    return { ...cached, fromCache: true };
  }

  if (inFlightInfo.has(url)) {
    const entry = await inFlightInfo.get(url);
    return { ...entry, fromCache: true };
  }

  const work = (async () => {
    if (looksLikeDirectImageUrl(url)) {
      const directImg = await extractDirectImage(url);
      if (directImg) return setCachedInfo(url, directImg, null, null);
    }

    if (/(?:twitter\.com|x\.com)\/[^/]+\/status\/\d+/i.test(url)) {
      const tweet = await extractTwitterPost(url);
      if (tweet) return setCachedInfo(url, tweet, null, null);
    }

    if (isKnownImagePostOnlyUrl(url)) {
      const post = await extractPostAndImages(url);
      return setCachedInfo(url, post, null, null);
    }

    const isMixedPostUrl =
      /instagram\.com\/(?:[^/]+\/)?(?:p|share)\//i.test(url) ||
      /(?:reddit\.com|redd\.it|facebook\.com|fb\.com)/i.test(url);

    if (isMixedPostUrl) {
      const { ytdlpPath, ffmpegPath } = await ensureBinaries();
      const [ytRes, postRes] = await Promise.allSettled([
        runYtdlpJson(ytdlpPath, url),
        extractPostAndImages(url),
      ]);

      if (ytRes.status === "fulfilled") {
        const { parsed: info, rawText } = ytRes.value;
        const postMeta = postRes.status === "fulfilled" ? postRes.value : null;
        const payload = buildVideoPayload(info, url, ffmpegPath, postMeta?.images, postMeta);
        return setCachedInfo(url, payload, info, rawText);
      }

      if (postRes.status === "fulfilled" && postRes.value) {
        return setCachedInfo(url, postRes.value, null, null);
      }

      const errMsg =
        postRes.status === "rejected"
          ? postRes.reason?.message
          : ytRes.status === "rejected"
          ? ytRes.reason?.message
          : "Could not extract video or images from this post.";
      throw new Error(errMsg);
    }

    try {
      const { ytdlpPath, ffmpegPath } = await ensureBinaries();
      const { parsed: info, rawText } = await runYtdlpJson(ytdlpPath, url);
      const payload = buildVideoPayload(info, url, ffmpegPath);
      return setCachedInfo(url, payload, info, rawText);
    } catch (ytdlpErr) {
      console.error(`[ytdlp-error] ${url}: ${ytdlpErr.message}`);
      if (isKnownVideoOnlyUrl(url)) {
        throw ytdlpErr;
      }
      try {
        const post = await extractPostAndImages(url);
        return setCachedInfo(url, post, null, null);
      } catch (postErr) {
        throw new Error(postErr.message || ytdlpErr.message || "Could not extract video or images.");
      }
    }
  })();

  inFlightInfo.set(url, work);
  try {
    const entry = await work;
    return { ...entry, fromCache: false };
  } finally {
    inFlightInfo.delete(url);
  }
}

module.exports = {
  resolveMediaInfo,
};
