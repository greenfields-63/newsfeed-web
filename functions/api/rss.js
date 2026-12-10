const ALLOWED_HOSTS = new Set([
  "news.google.com",
  "www.infobae.com",
  "infobae.com",
  "feeds.folha.uol.com.br",
  "www.scmp.com",
  "scmp.com",
  "en.mercopress.com",
  "mercopress.com",
  "www.israelnationalnews.com",
  "israelnationalnews.com",
  "www.timesofisrael.com",
  "timesofisrael.com",
  "www.israelhayom.co.il",
  "israelhayom.co.il",
  "www.ynet.co.il",
  "ynet.co.il",
  "www3.nhk.or.jp",
  "nhk.or.jp",
  "ria.ru",
  "tass.com",
  "tass.ru",
  "feeds.bbci.co.uk",
  "bbci.co.uk",
  "abcnews.go.com",
  "abcnews.com",
  "feeds.bloomberg.com",
  "www.bloomberg.com",
  "bloomberg.com",
  "www.cbsnews.com",
  "cbsnews.com",
  "moxie.foxnews.com",
  "foxnews.com",
  "feeds.nbcnews.com",
  "nbcnews.com",
  "search.cnbc.com",
  "www.cnbc.com",
  "cnbc.com",
  "www.cnn.com",
  "cnn.com",
  "www.france24.com",
  "france24.com",
  "www.amarujala.com",
  "amarujala.com",
  "thepaper.cn",
  "www.thepaper.cn",
  "rtve.es",
  "www.rtve.es",
  "abc.net.au",
  "www.abc.net.au",
  "sbs.com.au",
  "www.sbs.com.au",
  "al-akhbar.com",
  "www.al-akhbar.com",
  "annahar.com",
  "www.annahar.com"
]);

function isAllowlistedHost(hostname) {
  const lower = (hostname || "").toLowerCase();
  if (ALLOWED_HOSTS.has(lower)) return true;
  for (const allowed of ALLOWED_HOSTS) {
    if (lower.endsWith("." + allowed)) return true;
  }
  return false;
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const rawTargetUrl = url.searchParams.get("url");

  if (!rawTargetUrl) {
    return new Response(JSON.stringify({ error: "Missing 'url' parameter" }), {
      status: 400,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(rawTargetUrl);
  } catch {
    return new Response(JSON.stringify({ error: "Invalid 'url' parameter" }), {
      status: 400,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  if (!["http:", "https:"].includes(parsedTarget.protocol)) {
    return new Response(JSON.stringify({ error: "Only HTTP and HTTPS URLs are allowed" }), {
      status: 400,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  if (!isAllowlistedHost(parsedTarget.hostname)) {
    return new Response(JSON.stringify({ error: `Feed host is not allowlisted: ${parsedTarget.hostname}` }), {
      status: 403,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  try {
    let currentUrl = parsedTarget;
    let feedResponse = null;

    for (let redirects = 0; redirects <= 3; redirects++) {
      if (!["http:", "https:"].includes(currentUrl.protocol)) {
        return new Response(JSON.stringify({ error: "Only HTTP and HTTPS URLs are allowed" }), {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
      if (!isAllowlistedHost(currentUrl.hostname)) {
        return new Response(JSON.stringify({ error: `Feed host is not allowlisted: ${currentUrl.hostname}` }), {
          status: 403,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }

      const headers = {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      };

      if (!currentUrl.hostname.includes("news.google.com")) {
        headers["Referer"] = `${currentUrl.origin}/`;
      }

      feedResponse = await fetch(currentUrl.href, {
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
      });

      if (feedResponse.status >= 300 && feedResponse.status < 400) {
        const location = feedResponse.headers.get("location");
        if (!location || redirects === 3) {
          return new Response(JSON.stringify({ error: "Feed redirect limit exceeded" }), {
            status: 502,
            headers: {
              "Content-Type": "application/json",
              "Access-Control-Allow-Origin": "*",
            },
          });
        }
        currentUrl = new URL(location, currentUrl);
        continue;
      }
      break;
    }

    if (!feedResponse || !feedResponse.ok) {
      const status = feedResponse ? feedResponse.status : 502;
      return new Response(
        JSON.stringify({ error: `Feed responded with status ${status}` }),
        {
          status,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        }
      );
    }

    const xmlText = await feedResponse.text();
    if (xmlText.length > 6 * 1024 * 1024) {
      return new Response(JSON.stringify({ error: "Feed response exceeded 6 MB limit" }), {
        status: 413,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (!/^<(\?xml|rss\b|feed\b|rdf:RDF\b)/i.test(xmlText.trim())) {
      return new Response(JSON.stringify({ error: "Upstream response was not RSS or Atom XML" }), {
        status: 502,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    return new Response(xmlText, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=60, s-maxage=120",
      },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: "Failed to fetch feed: " + err.message }),
      {
        status: 500,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      }
    );
  }
}
