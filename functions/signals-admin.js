const RENDER_SIGNALS_ADMIN_PAGE = "https://worldcup-odds-backend.onrender.com/signals-admin";

export async function onRequest(context) {
  if (context.request.method !== "GET") {
    return new Response(null, { status: 405, headers: { Allow: "GET" } });
  }

  try {
    const response = await fetch(RENDER_SIGNALS_ADMIN_PAGE, {
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(15000)
    });
    const body = await response.text();
    return new Response(body, {
      status: response.status,
      headers: {
        "Content-Type": response.headers.get("Content-Type") || "text/html; charset=utf-8",
        "Cache-Control": "no-store"
      }
    });
  } catch (error) {
    return new Response("The Signals admin dashboard is temporarily unavailable.", {
      status: 502,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
    });
  }
}
