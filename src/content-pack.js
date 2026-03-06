export function normalizeQuery(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseToolCallTextJson(mcpResponse) {
  const content = mcpResponse?.result?.content;
  if (!Array.isArray(content) || content.length === 0) return null;

  const firstText = content.find((item) => item?.type === "text" && typeof item?.text === "string")?.text;
  if (!firstText) return null;

  try {
    return JSON.parse(firstText);
  } catch {
    return null;
  }
}

function truncateTo(value, maxChars) {
  const text = String(value || "");
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(0, maxChars - 1)) + "…";
}

function ensureHttps(uri) {
  if (!uri) return "";
  if (uri.startsWith("http://") || uri.startsWith("https://")) return uri;
  return `https://${uri}`;
}

function extractTitleFromMarkdown(markdown) {
  const text = String(markdown || "");
  const h1 = text.match(/^#\s+(.+)\s*$/m);
  if (h1?.[1]) return h1[1].trim();

  const h2 = text.match(/^##\s+(.+)\s*$/m);
  if (h2?.[1]) return h2[1].trim();

  return "";
}

function titleFromDocument(document) {
  const uri = document?.uri || "";
  const name = document?.name || "";
  const lastSegment = (uri || name).split("/").filter(Boolean).pop() || "";
  return lastSegment.replace(/[-_]/g, " ").trim();
}

function absolutizeCloudLinks(markdown) {
  return String(markdown || "").replace(/\]\(\/(storage|iam|resource-manager|composer)\/([^)\s]+)\)/g, (_match, area, rest) => {
    return `](https://cloud.google.com/${area}/${rest})`;
  });
}

function splitByHeadings(markdown) {
  const sections = [];
  const lines = String(markdown || "").split("\n");
  let current = { heading: "", level: 0, lines: [] };

  function pushCurrent() {
    if (current.lines.length > 0) sections.push(current);
    current = { heading: "", level: 0, lines: [] };
  }

  for (const line of lines) {
    const match = line.match(/^(#{1,6})\s+(.+)\s*$/);
    if (match) {
      pushCurrent();
      current.heading = match[2].trim();
      current.level = match[1].length;
      current.lines.push(line);
      continue;
    }

    current.lines.push(line);
  }

  pushCurrent();
  return sections;
}

function sectionScore(heading, body, queryNorm) {
  const headingText = String(heading || "").toLowerCase();
  const bodyText = String(body || "").toLowerCase();
  let score = 0;

  const keywords = [
    ["required roles", 8],
    ["required permissions", 8],
    ["iam", 4],
    ["create", 5],
    ["creating", 5],
    ["bucket", 3],
    ["gcloud", 7],
    ["command", 4],
    ["code sample", 6],
    ["client", 3],
    ["api", 3],
    ["location", 4],
    ["storage class", 4],
    ["uniform", 2],
    ["access control", 3],
  ];

  for (const [keyword, weight] of keywords) {
    if (headingText.includes(keyword)) score += weight;
    if (bodyText.includes(keyword)) score += Math.max(1, Math.floor(weight / 2));
  }

  if (body.includes("```")) score += 8;

  const terms = queryNorm.split(" ").filter(Boolean).slice(0, 6);
  for (const term of terms) {
    if (term.length < 3) continue;
    if (headingText.includes(term)) score += 2;
    if (bodyText.includes(term)) score += 1;
  }

  if (headingText.includes("explore further")) score -= 6;

  return score;
}

function extractHighSignalMarkdown(markdown, queryNorm, maxChars) {
  const cleaned = absolutizeCloudLinks(markdown);
  const rankedSections = splitByHeadings(cleaned)
    .map((section) => {
      const body = section.lines.join("\n");
      return { ...section, body, score: sectionScore(section.heading, body, queryNorm) };
    })
    .sort((left, right) => right.score - left.score);

  let output = "";
  const usedHeadings = new Set();

  for (const section of rankedSections) {
    if (output.length >= maxChars) break;
    if (section.score <= 0) continue;

    const dedupeKey = `${section.level}:${section.heading.toLowerCase()}`;
    if (usedHeadings.has(dedupeKey)) continue;
    usedHeadings.add(dedupeKey);

    const chunk = section.body.trim();
    if (!chunk) continue;

    const remaining = maxChars - output.length;
    output += `${output ? "\n\n" : ""}${truncateTo(chunk, remaining)}`;
  }

  if (!output) return truncateTo(cleaned.trim(), maxChars);
  return output;
}

export function buildContextPack({ query, chunks, documents, options }) {
  const docs = Array.isArray(documents) ? documents : [];
  const resultChunks = Array.isArray(chunks) ? chunks : [];
  const queryNorm = normalizeQuery(query);
  let remaining = options.expandMaxChars;

  return {
    kind: "developerknowledge_context_pack",
    query: String(queryNorm),
    sources: docs.map((document) => {
      const titleCandidate =
        extractTitleFromMarkdown(document?.content) || document?.description || titleFromDocument(document);

      return {
        name: document?.name || "",
        uri: ensureHttps(document?.uri || ""),
        title:
          String(titleCandidate).toLowerCase() === "explore further"
            ? titleFromDocument(document)
            : titleCandidate,
      };
    }),
    top_chunks: resultChunks.slice(0, 6).map((chunk) => ({
      parent: chunk?.parent || "",
      id: chunk?.id || "",
      content: truncateTo(chunk?.content || "", 700),
    })),
    documents: docs.flatMap((document) => {
      if (remaining <= 0) return [];

      const excerpt = extractHighSignalMarkdown(
        document?.content || "",
        queryNorm,
        Math.min(options.expandPerDocMaxChars, remaining)
      );

      remaining -= excerpt.length;

      return [
        {
          name: document?.name || "",
          uri: ensureHttps(document?.uri || ""),
          excerpt,
        },
      ];
    }),
    guidance: [
      "Use sources[].uri for citations and links.",
      "Prefer documents[].excerpt for condensed high-signal sections.",
      "Use top_chunks for relevance hints if excerpts miss details.",
    ],
  };
}
