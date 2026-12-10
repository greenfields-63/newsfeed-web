const RENDER_SIGNALS_URL = "https://worldcup-odds-backend.onrender.com/api/signals";

export async function onRequest(context) {
  if (context.request.method !== "GET") {
    return new Response(null, { status: 405, headers: { Allow: "GET" } });
  }

  try {
    const response = await fetch(RENDER_SIGNALS_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(15000)
    });

    const body = await response.text();
    return new Response(body, {
      status: response.status,
      headers: {
        "Content-Type": response.headers.get("Content-Type") || "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=30",
      }
    });
  } catch (error) {
    return Response.json(
      { error: "Signals are temporarily unavailable" },
      { status: 502 }
    );
  }
}
