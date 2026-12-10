const RENDER_SIGNALS_ADMIN_URL = "https://worldcup-odds-backend.onrender.com/api/admin/signals";

export async function onRequest(context) {
  const { request, params } = context;
  const id = params.id;
  if (!["PUT", "DELETE"].includes(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: "PUT, DELETE" } });
  }

  const headers = new Headers({
    Accept: "application/json",
    Authorization: request.headers.get("Authorization") || "",
  });
  if (request.method === "PUT") {
    headers.set("Content-Type", request.headers.get("Content-Type") || "application/json");
  }

  try {
    const response = await fetch(`${RENDER_SIGNALS_ADMIN_URL}/${encodeURIComponent(id)}`, {
      method: request.method,
      headers,
      body: request.method === "PUT" ? await request.text() : undefined,
      signal: AbortSignal.timeout(15000)
    });

    const body = response.status === 204 ? null : await response.text();
    return new Response(body, {
      status: response.status,
      headers: {
        "Content-Type": response.headers.get("Content-Type") || "application/json; charset=utf-8",
        "Cache-Control": "no-store"
      }
    });
  } catch (error) {
    return Response.json(
      { error: "Signals administration is temporarily unavailable" },
      { status: 502 }
    );
  }
}
