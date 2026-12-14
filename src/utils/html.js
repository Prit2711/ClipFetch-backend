/**
 * Decodes common HTML character entities.
 * @param {string} str
 * @returns {string}
 */
function decodeHtmlEntities(str) {
  if (!str) return "";
  return str
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)));
}

/**
 * Extracts <meta> property/name/itemprop + content pairs from HTML.
 * Supports double-quoted, single-quoted, and unquoted attributes.
 * @param {string} html
 * @returns {Array<{key: string, value: string}>}
 */
function parseMetaTags(html) {
  const metas = [];
  const tagRegex = /<meta\s+([^>]+)>/gi;
  let match;
  while ((match = tagRegex.exec(html)) !== null) {
    const attrs = match[1];
    const propMatch = attrs.match(
      /(?:property|name|itemprop)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>/]+))/i
    );
    const contentMatch = attrs.match(
      /content\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
    );
    const propVal = propMatch ? propMatch[1] ?? propMatch[2] ?? propMatch[3] : null;
    const contentVal = contentMatch ? contentMatch[1] ?? contentMatch[2] ?? contentMatch[3] : null;
    if (propVal && contentVal !== null && contentVal !== undefined) {
      metas.push({
        key: propVal.toLowerCase(),
        value: decodeHtmlEntities(contentVal.trim()),
      });
    }
  }
  return metas;
}

/**
 * Reads an attribute value from an HTML tag string regardless of attribute order.
 * @param {string} tagHtml
 * @param {string} attrName
 * @returns {string}
 */
function getAttr(tagHtml, attrName) {
  const re = new RegExp(`${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = tagHtml.match(re);
  return m ? decodeHtmlEntities((m[1] ?? m[2] ?? m[3] ?? "").trim()) : "";
}

module.exports = {
  decodeHtmlEntities,
  parseMetaTags,
  getAttr,
};
