const MODEL = "glm-4.7-flash";
const API_URL = "https://api.z.ai/api/paas/v4/chat/completions";
const MAX_RATE_LIMIT_RETRIES = 4;

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers }
  });
}

function cors(origin, env) {
  const allowed = env.ALLOWED_ORIGIN;
  if (!allowed || origin !== allowed) return {};
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin"
  };
}

function providerMessage(responseText) {
  try {
    const data = JSON.parse(responseText);
    const message = data?.error?.message || data?.message || data?.error;
    return typeof message === "string" ? message.slice(0, 300) : "Z.ai временно ограничил запросы.";
  } catch {
    return "Z.ai временно ограничил запросы.";
  }
}

function retryDelay(response, attempt) {
  const retryAfter = Number(response.headers.get("Retry-After"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(retryAfter * 1000, 15_000);
  }
  return Math.min(2000 * (2 ** attempt), 12_000) + Math.floor(Math.random() * 800);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "";
    const corsHeaders = cors(origin, env);

    if ((origin && !corsHeaders["Access-Control-Allow-Origin"]) ||
        (request.method === "POST" && origin !== env.ALLOWED_ORIGIN)) {
      return json({ error: "Origin is not allowed." }, 403);
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    if (url.pathname !== "/api/lecture") return json({ error: "Not found." }, 404, corsHeaders);
    if (request.method === "GET") return json({ ready: Boolean(env.GLM_API_KEY), model: MODEL }, 200, corsHeaders);
    if (request.method !== "POST") return json({ error: "Method not allowed." }, 405, corsHeaders);
    if (!env.GLM_API_KEY) return json({ error: "GLM_API_KEY is not configured." }, 503, corsHeaders);
    if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json") {
      return json({ error: "Expected application/json." }, 415, corsHeaders);
    }

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    // Basic per-isolate abuse guard. Configure a Cloudflare rate-limiting rule for stronger protection.
    const now = Date.now();
    const bucket = globalThis.__lectumRate ??= new Map();
    const previous = bucket.get(ip) || { start: now, count: 0 };
    if (now - previous.start > 60_000) { previous.start = now; previous.count = 0; }
    previous.count += 1;
    bucket.set(ip, previous);
    if (previous.count > 8) return json({ error: "Rate limit exceeded. Try again later." }, 429, corsHeaders);
    if (bucket.size > 2000) {
      for (const [key, value] of bucket) if (now - value.start > 120_000) bucket.delete(key);
    }

    let body;
    try {
      const raw = await request.text();
      if (raw.length > 300_000) return json({ error: "Request too large." }, 413, corsHeaders);
      body = JSON.parse(raw);
    } catch { return json({ error: "Invalid JSON." }, 400, corsHeaders); }

    const messages = body?.messages;
    if (!Array.isArray(messages) || messages.length !== 2 ||
        messages[0]?.role !== "system" || messages[1]?.role !== "user" ||
        typeof messages[0]?.content !== "string" || typeof messages[1]?.content !== "string" ||
        !messages[0].content.trim() || !messages[1].content.trim() ||
        messages[0].content.length > 30_000 || messages[1].content.length > 40_000) {
      return json({ error: "Invalid request payload." }, 400, corsHeaders);
    }

    try {
      const payload = {
        model: MODEL,
        messages,
        max_tokens: 8192,
        temperature: 0.2,
        thinking: { type: "disabled" },
        stream: false
      };

      // GLM-4.7-Flash allows one concurrent request on this account.
      // Back off and retry when another visitor is using the shared key.
      let upstream;
      let responseText = "";
      for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt++) {
        upstream = await fetch(API_URL, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${env.GLM_API_KEY}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(240_000)
        });
        responseText = await upstream.text();
        if (upstream.status !== 429 || attempt === MAX_RATE_LIMIT_RETRIES) break;
        await new Promise(resolve => setTimeout(resolve, retryDelay(upstream, attempt)));
      }

      if (!upstream.ok) {
        const details = upstream.status === 429
          ? { providerMessage: providerMessage(responseText), retries: MAX_RATE_LIMIT_RETRIES, split: true }
          : upstream.status === 524
            ? { split: true, providerMessage: "Z.ai не успел обработать этот фрагмент. Lectum попробует разделить его на меньшие части." }
            : {};
        return json({
          error: "The model provider returned an error.",
          providerStatus: upstream.status,
          ...details
        }, upstream.status, corsHeaders);
      }
      let result;
      try { result = JSON.parse(responseText); }
      catch { return json({ error: "The model provider returned invalid JSON." }, 502, corsHeaders); }
      return json(result, 200, corsHeaders);
    } catch {
      return json({ error: "Could not reach the model provider." }, 502, corsHeaders);
    }
  }
};
