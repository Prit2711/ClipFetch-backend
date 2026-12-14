const path = require("path");
const { BROWSER_HEADERS, CRAWLER_HEADERS } = require("../config");
const { fetchWithTimeout } = require("../utils/url");
const { guessImageExt } = require("../utils/filename");
const { decodeHtmlEntities, parseMetaTags, getAttr } = require("../utils/html");
const { attachDownloadTokens } = require("./cache");

function looksLikeDirectImageUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const p = u.pathname.toLowerCase();
    const h = u.hostname.toLowerCase();
    if (/\.(jpg|jpeg|png|webp|gif|avif|bmp)$/.test(p)) return true;
    if (h === "i.redd.it" || h === "i.imgur.com" || h === "pbs.twimg.com" || h === "picsum.photos") {
      return true;
    }
  } catch {
    // Ignore malformed URLs
  }
  return false;
}

async function extractDirectImage(url) {
  const res = await fetchWithTimeout(url, { headers: BROWSER_HEADERS }, 15000);
  const ct = (res.headers.get("content-type") || "").toLowerCase();
  if (!res.ok) {
    throw new Error(`Could not fetch image (HTTP ${res.status})`);
  }
  if (!ct.startsWith("image/")) {
    return null;
  }

  const finalUrl = res.url || url;
  const ext = guessImageExt(finalUrl, ct);
  const host = new URL(finalUrl).hostname.replace(/^www\./, "");
  const nameFromPath = path.basename(new URL(finalUrl).pathname).replace(/\.[a-z0-9]+$/i, "") || "image";
  const images = attachDownloadTokens(
    [{ url: finalUrl, ext, label: "Original Image" }],
    nameFromPath,
    finalUrl
  );

  return {
    kind: "image",
    title: nameFromPath,
    thumbnail: images[0]?.previewUrl || finalUrl,
    duration: 0,
    durationText: "",
    uploader: "",
    platform: host,
    webpageUrl: finalUrl,
    options: [],
    images,
  };
}

async function extractYouTubePost(url) {
  if (!/youtube\.com\/(?:post\/|channel\/[^/]+\/community|@[^/]+\/community)/i.test(url)) {
    return null;
  }

  try {
    const res = await fetchWithTimeout(url, { headers: BROWSER_HEADERS }, 15000);
    if (!res.ok) return null;
    const html = await res.text();

    const dataMatch = html.match(/var\s+ytInitialData\s*=\s*(\{.*?\});\s*<\/script>/s);
    const rawImages = [];
    let title = "YouTube Community Post";
    let uploader = "";

    if (dataMatch) {
      try {
        const ytData = JSON.parse(dataMatch[1]);
        const stack = [ytData];
        while (stack.length) {
          const node = stack.pop();
          if (!node || typeof node !== "object") continue;

          if (node.backstagePostRenderer) {
            const p = node.backstagePostRenderer;
            const textRuns = p.contentText?.runs;
            if (Array.isArray(textRuns)) {
              const txt = textRuns.map((r) => r.text || "").join("").trim();
              if (txt) title = txt.slice(0, 140);
            }
            const authRuns = p.authorText?.runs;
            if (Array.isArray(authRuns)) {
              uploader = authRuns.map((r) => r.text || "").join("").trim();
            }
          }

          if (node.backstageImageRenderer?.image?.thumbnails?.length) {
            const thumbs = node.backstageImageRenderer.image.thumbnails;
            const best = thumbs[thumbs.length - 1]?.url;
            if (best) rawImages.push({ url: best, label: "Post Image" });
          }

          if (Array.isArray(node)) {
            for (const item of node) stack.push(item);
          } else {
            for (const val of Object.values(node)) stack.push(val);
          }
        }
      } catch {
        // Fallback regex below
      }
    }

    if (!rawImages.length) {
      const ytImgMatches = html.matchAll(
        /"backstageImageRenderer"\s*:\s*\{.*?"url"\s*:\s*"(https:\/\/yt3\.ggpht\.com\/[^"]+)"/gs
      );
      for (const m of ytImgMatches) {
        rawImages.push({ url: m[1].replace(/\\u0026/g, "&"), label: "Post Image" });
      }
    }

    if (!rawImages.length) return null;
    const images = attachDownloadTokens(rawImages, title.slice(0, 80), url);
    return {
      kind: "post",
      title,
      thumbnail: images[0]?.previewUrl || "",
      duration: 0,
      durationText: "",
      uploader,
      platform: "YouTube Post",
      webpageUrl: url,
      options: [],
      images,
    };
  } catch {
    return null;
  }
}

async function extractTwitterPost(url) {
  const m = url.match(/(?:twitter\.com|x\.com)\/([^/]+)\/status\/(\d+)/i);
  if (!m) return null;
  const [, user, statusId] = m;

  let data = null;
  for (const apiBase of ["https://api.fxtwitter.com", "https://api.vxtwitter.com"]) {
    try {
      const res = await fetchWithTimeout(
        `${apiBase}/${encodeURIComponent(user)}/status/${statusId}`,
        { headers: { "User-Agent": BROWSER_HEADERS["User-Agent"], Accept: "application/json" } },
        10000
      );
      if (res.ok) {
        data = await res.json();
        break;
      }
    } catch {
      // Try next mirror
    }
  }

  if (!data) return null;

  const tweet = data.tweet || data;
  const title = (tweet.text || `Post by @${user}`).slice(0, 140);
  const uploader = tweet.author?.name || tweet.user_name || `@${user}`;

  const rawPhotos = [];
  if (Array.isArray(tweet.media?.photos)) {
    for (const p of tweet.media.photos) {
      if (p.url) rawPhotos.push({ url: p.url, label: "Photo" });
    }
  } else if (Array.isArray(tweet.media_extended)) {
    for (const item of tweet.media_extended) {
      if (item.type === "image" && item.url) {
        rawPhotos.push({ url: item.url, label: "Photo" });
      }
    }
  }

  const rawVideos = Array.isArray(tweet.media?.videos)
    ? tweet.media.videos
    : Array.isArray(tweet.media_extended)
    ? tweet.media_extended.filter((x) => x.type === "video" || x.type === "gif")
    : [];

  if (rawVideos.length > 0 && rawPhotos.length === 0) return null;
  if (!rawPhotos.length) return null;

  const images = attachDownloadTokens(rawPhotos, title, url);
  return {
    kind: "post",
    title,
    thumbnail: images[0]?.previewUrl || "",
    duration: 0,
    durationText: "",
    uploader,
    platform: "X / Twitter",
    webpageUrl: url,
    options: [],
    images,
  };
}

async function extractRedditPost(url) {
  const parsed = new URL(url);
  if (!parsed.hostname.includes("reddit.com") && !parsed.hostname.includes("redd.it")) {
    return null;
  }

  let targetUrl = url;
  if (parsed.hostname.includes("redd.it") || /\/s\/[A-Za-z0-9]+/.test(parsed.pathname)) {
    try {
      const resolved = await fetchWithTimeout(url, { headers: BROWSER_HEADERS }, 10000);
      targetUrl = resolved.url || url;
    } catch {
      // Keep original
    }
  }

  const clean = targetUrl.split("?")[0].replace(/\/$/, "");
  try {
    const res = await fetchWithTimeout(
      `${clean}.json?raw_json=1`,
      { headers: { "User-Agent": "web:clipfetch:v2.0.0 (by /u/clipfetch_app)", Accept: "application/json" } },
      10000
    );
    if (res.ok) {
      const json = await res.json();
      let post = Array.isArray(json)
        ? json[0]?.data?.children?.[0]?.data
        : json?.data?.children?.[0]?.data;
      if (post?.crosspost_parent_list?.[0]) {
        post = post.crosspost_parent_list[0];
      }
      if (post) {
        const rawImages = [];
        if (post.is_gallery && post.gallery_data?.items && post.media_metadata) {
          for (const item of post.gallery_data.items) {
            const meta = post.media_metadata[item.media_id];
            const imgUrl = meta?.s?.u || meta?.s?.gif;
            if (imgUrl) rawImages.push({ url: decodeHtmlEntities(imgUrl), label: "Gallery Image" });
          }
        } else if (post.url && /\.(jpg|jpeg|png|webp|gif)(?:\?|$)/i.test(post.url)) {
          rawImages.push({ url: decodeHtmlEntities(post.url), label: "Post Image" });
        } else if (post.preview?.images?.[0]?.source?.url) {
          rawImages.push({ url: decodeHtmlEntities(post.preview.images[0].source.url), label: "Post Image" });
        }

        if (rawImages.length) {
          const images = attachDownloadTokens(rawImages, post.title || "Reddit Post", targetUrl);
          return {
            kind: "post",
            title: post.title || "Reddit Post",
            thumbnail: images[0]?.previewUrl || "",
            duration: 0,
            durationText: "",
            uploader: post.author ? `u/${post.author}` : "",
            platform: post.subreddit_name_prefixed || "Reddit",
            webpageUrl: targetUrl,
            options: [],
            images,
          };
        }
      }
    }
  } catch {
    // Fallback to crawler HTML extraction
  }

  try {
    const htmlRes = await fetchWithTimeout(targetUrl, { headers: CRAWLER_HEADERS }, 10000);
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      const metas = parseMetaTags(html);
      const rawImages = metas
        .filter(
          (m) =>
            (m.key === "og:image" || m.key === "twitter:image") &&
            m.value.startsWith("http") &&
            !m.value.includes("redditstatic.com/desktop2x/img/favicon")
        )
        .map((m) => ({ url: m.value, label: "Post Image" }));

      if (rawImages.length) {
        const title = metas.find((m) => m.key === "og:title")?.value || "Reddit Post";
        const images = attachDownloadTokens(rawImages, title.slice(0, 80), targetUrl);
        return {
          kind: "post",
          title,
          thumbnail: images[0]?.previewUrl || "",
          duration: 0,
          durationText: "",
          uploader: "",
          platform: "Reddit",
          webpageUrl: targetUrl,
          options: [],
          images,
        };
      }
    }
  } catch {
    // Ignore
  }

  return null;
}

async function extractInstagramPost(url) {
  if (!/instagram\.com/i.test(url)) return null;

  let resolvedUrl = url;
  if (/instagram\.com\/share\//i.test(url)) {
    try {
      const r = await fetchWithTimeout(url, { headers: BROWSER_HEADERS }, 10000);
      if (r.url) resolvedUrl = r.url;
    } catch {
      // Keep original
    }
  }

  const m = resolvedUrl.match(/instagram\.com\/(?:[^/]+\/)?(?:p|reel|tv)\/([A-Za-z0-9_-]+)/i);
  const shortcode = m?.[1] || "";

  const candidates = [];
  if (shortcode) {
    candidates.push(
      { pageUrl: `https://www.instagram.com/p/${shortcode}/embed/captioned/`, headers: BROWSER_HEADERS },
      { pageUrl: `https://www.instagram.com/p/${shortcode}/embed/`, headers: BROWSER_HEADERS },
      { pageUrl: `https://www.instagram.com/p/${shortcode}/`, headers: CRAWLER_HEADERS }
    );
  }
  candidates.push({ pageUrl: resolvedUrl, headers: CRAWLER_HEADERS });

  for (const { pageUrl, headers } of candidates) {
    try {
      const res = await fetchWithTimeout(pageUrl, { headers }, 12000);
      if (!res.ok) continue;
      const html = await res.text();

      const rawImages = [];
      const seen = new Set();
      const addCandidate = (raw, label) => {
        if (!raw) return;
        const cleaned = decodeHtmlEntities(raw.replace(/\\u0026/g, "&").replace(/\\\//g, "/"));
        if (
          !cleaned.startsWith("http") ||
          cleaned.includes("s150x150") ||
          cleaned.includes("s100x100") ||
          cleaned.includes("static.cdninstagram.com") ||
          cleaned.includes("rsrc.php") ||
          seen.has(cleaned)
        ) {
          return;
        }
        seen.add(cleaned);
        rawImages.push({ url: cleaned, label });
      };

      for (const dm of html.matchAll(/"display_url"\s*:\s*"(https:[^"]+)"/g)) {
        addCandidate(dm[1], "Post Image");
      }

      for (const it of html.matchAll(/<img\b[^>]*>/gi)) {
        const tag = it[0];
        const cls = getAttr(tag, "class");
        const src = getAttr(tag, "src");
        if (cls.includes("EmbeddedMediaImage") || (src.includes("cdninstagram.com") && !cls.includes("Avatar"))) {
          addCandidate(src, "Post Image");
        }
      }

      const rawVideos = [];
      for (const vm of html.matchAll(/"video_url"\s*:\s*"(https:[^"]+)"/g)) {
        const cleanedVid = decodeHtmlEntities(vm[1].replace(/\\u0026/g, "&").replace(/\\\//g, "/"));
        if (cleanedVid && !rawVideos.includes(cleanedVid)) {
          rawVideos.push(cleanedVid);
        }
      }

      const metas = parseMetaTags(html);
      for (const meta of metas) {
        if (meta.key === "og:image" || meta.key === "og:image:secure_url" || meta.key === "twitter:image") {
          addCandidate(meta.value, "Post Image");
        }
        if ((meta.key === "og:video" || meta.key === "og:video:secure_url") && meta.value.startsWith("http")) {
          if (!rawVideos.includes(meta.value)) rawVideos.push(meta.value);
        }
      }

      if (rawImages.length || rawVideos.length) {
        const titleMeta =
          metas.find((x) => x.key === "og:title")?.value ||
          metas.find((x) => x.key === "og:description")?.value ||
          (shortcode ? `Instagram Post (${shortcode})` : "Instagram Post");
        const images = attachDownloadTokens(rawImages, titleMeta.slice(0, 80), pageUrl);
        const options = rawVideos.map((vUrl, idx) => ({
          id: idx === 0 ? "direct_mp4" : `direct_mp4_${idx + 1}`,
          label: rawVideos.length > 1 ? `Video ${idx + 1} (MP4)` : "Video (MP4)",
          badge: "MP4",
          type: "video",
          ext: "mp4",
          filesize: 0,
          directUrl: vUrl,
        }));
        return {
          kind: options.length ? "video" : "post",
          title: titleMeta,
          thumbnail: images[0]?.previewUrl || "",
          duration: 0,
          durationText: "",
          uploader: "",
          platform: "Instagram",
          webpageUrl: resolvedUrl,
          options,
          images,
        };
      }
    } catch {
      // Try next candidate
    }
  }

  return null;
}

async function extractFacebookPost(url) {
  if (!/(?:facebook\.com|fb\.com|fb\.watch)/i.test(url)) return null;

  for (const headers of [CRAWLER_HEADERS, BROWSER_HEADERS]) {
    try {
      const res = await fetchWithTimeout(url, { headers }, 12000);
      if (!res.ok) continue;
      const html = await res.text();
      const metas = parseMetaTags(html);
      const rawImages = metas
        .filter(
          (m) =>
            (m.key === "og:image" || m.key === "og:image:secure_url" || m.key === "twitter:image") &&
            m.value.startsWith("http") &&
            !m.value.includes("static.xx.fbcdn.net")
        )
        .map((m) => ({ url: m.value, label: "Facebook Post Image" }));

      const rawVideos = metas
        .filter(
          (m) =>
            (m.key === "og:video" || m.key === "og:video:secure_url") &&
            m.value.startsWith("http")
        )
        .map((m) => m.value);

      if (rawImages.length || rawVideos.length) {
        const title =
          metas.find((m) => m.key === "og:title")?.value ||
          metas.find((m) => m.key === "og:description")?.value ||
          "Facebook Post";
        const images = attachDownloadTokens(rawImages, title.slice(0, 80), res.url || url);
        const options = [...new Set(rawVideos)].map((vUrl, idx) => ({
          id: idx === 0 ? "direct_mp4" : `direct_mp4_${idx + 1}`,
          label: rawVideos.length > 1 ? `Video ${idx + 1} (MP4)` : "Video (MP4)",
          badge: "MP4",
          type: "video",
          ext: "mp4",
          filesize: 0,
          directUrl: vUrl,
        }));
        return {
          kind: options.length ? "video" : "post",
          title,
          thumbnail: images[0]?.previewUrl || "",
          duration: 0,
          durationText: "",
          uploader: "",
          platform: "Facebook",
          webpageUrl: res.url || url,
          options,
          images,
        };
      }
    } catch {
      // Try next header
    }
  }
  return null;
}

async function extractGenericPostOrImages(url) {
  let res = await fetchWithTimeout(url, { headers: BROWSER_HEADERS }, 15000);
  if (!res.ok) {
    res = await fetchWithTimeout(url, { headers: CRAWLER_HEADERS }, 15000);
  }
  if (!res.ok) {
    throw new Error(`Could not load page (HTTP ${res.status}).`);
  }

  const finalUrl = res.url || url;
  const ct = (res.headers.get("content-type") || "").toLowerCase();

  if (ct.startsWith("image/")) {
    const ext = guessImageExt(finalUrl, ct);
    const nameFromPath = path.basename(new URL(finalUrl).pathname).replace(/\.[a-z0-9]+$/i, "") || "image";
    const images = attachDownloadTokens(
      [{ url: finalUrl, ext, label: "Original Image" }],
      nameFromPath,
      finalUrl
    );
    return {
      kind: "image",
      title: nameFromPath,
      thumbnail: images[0]?.previewUrl || "",
      duration: 0,
      durationText: "",
      uploader: "",
      platform: new URL(finalUrl).hostname.replace(/^www\./, ""),
      webpageUrl: finalUrl,
      options: [],
      images,
    };
  }

  if (!ct.includes("text/html") && !ct.includes("application/xhtml")) {
    throw new Error("This link does not point to a supported video, post, or image.");
  }

  const html = await res.text();
  const metas = parseMetaTags(html);
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const title =
    metas.find((m) => m.key === "og:title")?.value ||
    metas.find((m) => m.key === "twitter:title")?.value ||
    (titleMatch ? decodeHtmlEntities(titleMatch[1].trim()) : "") ||
    new URL(finalUrl).hostname;
  const platform =
    metas.find((m) => m.key === "og:site_name")?.value ||
    new URL(finalUrl).hostname.replace(/^www\./, "");

  const rawImages = [];
  const seen = new Set();
  const pushImg = (candidate, label) => {
    if (!candidate) return;
    try {
      const resolved = new URL(decodeHtmlEntities(candidate), finalUrl).toString();
      const lower = resolved.toLowerCase();
      if (
        !resolved.startsWith("http") ||
        lower.endsWith(".svg") ||
        lower.includes("favicon") ||
        lower.includes("sprite") ||
        lower.includes("1x1") ||
        seen.has(resolved)
      ) {
        return;
      }
      seen.add(resolved);
      rawImages.push({ url: resolved, label });
    } catch {
      // Ignore invalid URL
    }
  };

  for (const meta of metas) {
    if (
      meta.key === "og:image" ||
      meta.key === "og:image:secure_url" ||
      meta.key === "twitter:image" ||
      meta.key === "twitter:image:src"
    ) {
      pushImg(meta.value, "Post Image");
    }
  }

  const linkImg = html.match(/<link[^>]+rel=["']image_src["'][^>]+href=["']([^"']+)["']/i);
  if (linkImg) pushImg(linkImg[1], "Post Image");

  if (rawImages.length === 0) {
    for (const im of html.matchAll(/<img\b[^>]*>/gi)) {
      const tag = im[0];
      const lowerTag = tag.toLowerCase();
      if (lowerTag.includes("avatar") || lowerTag.includes("logo") || lowerTag.includes("icon")) continue;
      const src = getAttr(tag, "src") || getAttr(tag, "data-src");
      if (src) pushImg(src, "Page Image");
      if (rawImages.length >= 12) break;
    }
  }

  if (!rawImages.length) {
    throw new Error("No downloadable video or images found on this post. (Private or login-only posts cannot be accessed.)");
  }

  const images = attachDownloadTokens(rawImages, title.slice(0, 80), finalUrl);
  return {
    kind: "post",
    title,
    thumbnail: images[0]?.previewUrl || "",
    duration: 0,
    durationText: "",
    uploader: "",
    platform,
    webpageUrl: finalUrl,
    options: [],
    images,
  };
}

async function extractPostAndImages(url) {
  return (
    (await extractYouTubePost(url)) ||
    (await extractTwitterPost(url)) ||
    (await extractRedditPost(url)) ||
    (await extractInstagramPost(url)) ||
    (await extractFacebookPost(url)) ||
    (await extractGenericPostOrImages(url))
  );
}

module.exports = {
  looksLikeDirectImageUrl,
  extractDirectImage,
  extractTwitterPost,
  extractPostAndImages,
};
