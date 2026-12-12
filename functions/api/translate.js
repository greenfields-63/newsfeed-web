const CACHE_KEY = "newsfeed/translations-cache.json";
const AI_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const TARGET = "en";
const MAX_BATCH = 20;
const MAX_ITEMS = 300;
const MAX_CACHE_ENTRIES = 30000;
const TARGET_NAME = "English";
const IN_FLIGHT_TRANSLATIONS = new Map();
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 15;
const CLIENT_RATE_BUCKETS = new Map();

function constantTimeEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function checkTranslateAccess(request, env) {
  const expectedToken = typeof env.TRANSLATE_API_TOKEN === "string" ? env.TRANSLATE_API_TOKEN.trim() : "";
  const authHeader = request.headers.get("authorization") || "";
  const bearerMatch = authHeader.match(/^Bearer\s+([^\s]+)$/i);
  const hasValidToken = Boolean(expectedToken && bearerMatch && constantTimeEquals(bearerMatch[1], expectedToken));
  if (hasValidToken) return { ok: true, trustedWorker: true };

  const requestUrl = new URL(request.url);
  const originHeader = request.headers.get("origin");
  if (originHeader) {
    let parsedOrigin;
    try {
      parsedOrigin = new URL(originHeader).origin;
    } catch {
      return { ok: false, status: 403, error: "Invalid request origin" };
    }
    if (parsedOrigin !== requestUrl.origin) {
      return { ok: false, status: 403, error: "Cross-origin translation requests are not allowed" };
    }
  }

  const fetchSite = (request.headers.get("sec-fetch-site") || "").toLowerCase();
  if (fetchSite === "cross-site") {
    return { ok: false, status: 403, error: "Cross-site translation requests are not allowed" };
  }

  const clientIp = request.headers.get("cf-connecting-ip");
  if (expectedToken && !originHeader && !clientIp) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  if (clientIp) {
    const now = Date.now();
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    if (CLIENT_RATE_BUCKETS.size > 500) {
      for (const [ip, timestamps] of CLIENT_RATE_BUCKETS) {
        if (!timestamps.length || timestamps[timestamps.length - 1] < cutoff) {
          CLIENT_RATE_BUCKETS.delete(ip);
        }
      }
    }
    const recent = (CLIENT_RATE_BUCKETS.get(clientIp) || []).filter(ts => ts > cutoff);
    if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
      return { ok: false, status: 429, error: "Too many translation requests" };
    }
    recent.push(now);
    CLIENT_RATE_BUCKETS.set(clientIp, recent);
  }

  return { ok: true, trustedWorker: false };
}

export async function onRequestGet({ env }) {
  if (!env.NEWS_SNAPSHOT_BUCKET) {
    return Response.json({ error: "Storage is not configured" }, { status: 503 });
  }
  const head = await env.NEWS_SNAPSHOT_BUCKET.head(CACHE_KEY);
  if (!head) {
    return Response.json({ exists: false });
  }
  const body = await env.NEWS_SNAPSHOT_BUCKET.get(CACHE_KEY);
  const data = body ? await body.json().catch(() => ({})) : {};
  return Response.json({
    exists: true,
    sizeBytes: head.size,
    updatedAt: head.customMetadata?.updatedAt || null,
    entries: Object.keys(data).length
  });
}

export async function onRequestPost({ request, env }) {
  if (!env.NEWS_SNAPSHOT_BUCKET) {
    return Response.json({ error: "Storage is not configured" }, { status: 503 });
  }

  const access = checkTranslateAccess(request, env);
  if (!access.ok) {
    return Response.json(
      { error: access.error },
      { status: access.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const target = String(payload?.target || TARGET).toLowerCase().split("-")[0];
  if (target !== TARGET) {
    return Response.json({ error: "Only English translation is supported" }, { status: 400 });
  }

  const items = Array.isArray(payload?.items) ? payload.items.slice(0, MAX_ITEMS) : [];
  const englishTranslations = {};
  const groups = new Map();
  for (const item of items) {
    if (!item || typeof item.id !== "string" || typeof item.text !== "string") continue;
    const text = normalizeText(item.text);
    if (!text || text.length > 350) continue;
    const itemLang = typeof item.lang === "string" ? item.lang.toLowerCase().split("-")[0] : "";
    if (itemLang === TARGET) {
      englishTranslations[item.id] = text;
      continue;
    }
    let group = groups.get(text);
    if (!group) {
      group = { text, ids: [], langs: new Set() };
      groups.set(text, group);
    }
    group.ids.push(item.id);
    if (itemLang) group.langs.add(itemLang);
  }

  if (!groups.size) {
    return Response.json({ translations: englishTranslations }, { headers: { "Cache-Control": "no-store" } });
  }

  const bucket = env.NEWS_SNAPSHOT_BUCKET;
  const cacheObject = await bucket.get(CACHE_KEY);
  const cache = cacheObject ? await cacheObject.json().catch(() => ({})) : {};

  const translations = { ...englishTranslations };
  const pending = [];
  const newEntries = {};
  for (const group of groups.values()) {
    const key = hashKey(group.text);
    let value = typeof cache[key] === "string" ? cache[key] : "";
    if (!value) {
      // Reuse legacy lang|text entries so already-paid translations aren't billed again.
      for (const lang of group.langs) {
        const legacyKey = hashKey(`${lang}|${group.text}`);
        if (typeof cache[legacyKey] === "string" && cache[legacyKey]) {
          value = cache[legacyKey];
          cache[key] = value;
          newEntries[key] = value;
          break;
        }
      }
    }
    if (value) {
      for (const id of group.ids) translations[id] = value;
    } else {
      pending.push(group);
    }
  }

  let added = 0;
  let neurons = 0;
  let firstError = null;
  if (pending.length && env.AI) {
    const chunks = [];
    for (let i = 0; i < pending.length; i += MAX_BATCH) {
      chunks.push(pending.slice(i, i + MAX_BATCH));
    }
    const results = await mapWithLimit(chunks, 3, async (chunk) => {
      const key = chunk.map(item => item.text).sort().join("\n");
      const inFlight = IN_FLIGHT_TRANSLATIONS.get(key);
      if (inFlight) return inFlight;
      const promise = translateChunk(env, chunk);
      IN_FLIGHT_TRANSLATIONS.set(key, promise);
      try {
        return await promise;
      } finally {
        IN_FLIGHT_TRANSLATIONS.delete(key);
      }
    });
    for (let c = 0; c < chunks.length; c++) {
      const chunk = chunks[c];
      const res = results[c];
      if (res && typeof res.neurons === "number") neurons += res.neurons;
      if (res && res.error && !firstError) firstError = res.error;
      const out = res ? res.out : null;
      if (!Array.isArray(out) || out.length !== chunk.length) continue;
      for (let i = 0; i < chunk.length; i++) {
        const translated = typeof out[i] === "string" ? out[i].trim() : "";
        if (!translated) continue;
        const cacheKey = hashKey(chunk[i].text);
        cache[cacheKey] = translated;
        newEntries[cacheKey] = translated;
        for (const id of chunk[i].ids) translations[id] = translated;
        added++;
      }
    }
  }

  if (Object.keys(newEntries).length > 0) {
    await saveCacheWithMerge(bucket, newEntries, cacheObject, cache);
  }

  const body = { translations };
  if (payload && payload.debug === true) {
    body.debug = {
      uniqueTexts: groups.size,
      pending: pending.length,
      added,
      neurons: Number(neurons.toFixed(4)),
      hasAI: Boolean(env.AI),
      error: firstError
    };
  }
  return Response.json(body, {
    headers: { "Cache-Control": "no-store" }
  });
}

async function translateChunk(env, chunk) {
  const texts = chunk.map(item => item.text);
  const system = [
    `Translate each headline to ${TARGET_NAME}.`,
    `Keep it concise; preserve original meaning and context accurately.`,
    `Always use standard English newsroom spellings for proper names, places, and political figures (e.g. איזנקוט -> Eisenkot, נתניהו -> Netanyahu, גנץ -> Gantz, חזבאללה -> Hezbollah, חמאס -> Hamas, צה"ל -> IDF, י-ם -> Jerusalem). Never translate proper names as common dictionary words or substitute places.`,
    `Translate Israeli political and parliamentary terms accurately (e.g. החוק הנורבגי / הנורבגים -> Norwegian Law / Norwegian Law MPs, חוק הגיוס -> Draft Law).`,
    `Strip trailing publisher branding tags like "- היום" or "- 新华网" cleanly without adding garbled words.`,
    `No commentary or quotes. If already in ${TARGET_NAME}, return unchanged.`,
    `Output ONLY a JSON array of strings, same length and order as the input.`
  ].join(" ");

  try {
    const result = await env.AI.run(AI_MODEL, {
      messages: [
        { role: "system", content: system },
        { role: "user", content: JSON.stringify(texts) }
      ],
      temperature: 0,
      max_tokens: 2048,
      chat_template_kwargs: { enable_thinking: false }
    });
    const text = typeof result?.response === "string"
      ? result.response
      : typeof result?.response?.response === "string"
        ? result.response.response
        : typeof result?.choices?.[0]?.message?.content === "string"
          ? result.choices[0].message.content
          : "";
    const neurons = Number(result?.usage?.neurons ?? 0) || 0;
    const parsed = extractJsonArray(text);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      console.warn(`Translation batch unparseable`);
      const snippet = text ? text.slice(0, 120) : `empty output (${JSON.stringify(result).slice(0, 120)})`;
      return { out: null, neurons, error: `parse_mismatch: ${snippet}` };
    }
    const out = texts.map((original, i) => {
      const val = parsed[i];
      return typeof val === "string" && val.trim() ? val.trim() : original;
    });
    return { out, neurons };
  } catch (error) {
    const detail = {
      name: error?.name ?? null,
      code: error?.code ?? null,
      status: error?.status ?? null,
      cause: error?.cause?.message ?? null,
      message: error?.message ?? String(error)
    };
    console.error("Workers AI translation failed:", detail);
    return { out: null, neurons: 0, error: `ai_error: ${JSON.stringify(detail)}` };
  }
}

function extractJsonArray(text) {
  if (!text) return null;
  let cleaned = text.trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) cleaned = fence[1].trim();
  const start = cleaned.indexOf("[");
  const end = cleaned.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

function normalizeText(value) {
  return String(value).replace(/\s+/g, " ").trim();
}

async function saveCacheWithMerge(bucket, newEntries, initialObject, initialCache) {
  let currentObject = initialObject;
  let currentCache = initialCache;
  for (let attempt = 0; attempt < 3; attempt++) {
    const merged = pruneCache({ ...currentCache, ...newEntries });
    const etag = currentObject?.etag || null;
    const putResult = await bucket.put(CACHE_KEY, JSON.stringify(merged), {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
      customMetadata: { updatedAt: new Date().toISOString() },
      onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: "*" }
    });
    if (putResult !== null) return;
    currentObject = await bucket.get(CACHE_KEY);
    currentCache = currentObject ? await currentObject.json().catch(() => ({})) : {};
  }
  console.warn("Translation cache merge exhausted retries due to concurrent writes");
}

function pruneCache(cache) {
  const keys = Object.keys(cache);
  if (keys.length <= MAX_CACHE_ENTRIES) return cache;
  const keep = keys.slice(keys.length - Math.floor(MAX_CACHE_ENTRIES / 2));
  const pruned = {};
  for (const key of keep) pruned[key] = cache[key];
  return pruned;
}

function hashKey(str) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return "h" + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

async function mapWithLimit(items, limit, callback) {
  const results = new Array(items.length);
  let nextIndex = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex++;
        results[index] = await callback(items[index], index);
      }
    })
  );
  return results;
}
