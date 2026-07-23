import indexHtml from "../dist/index.html" with { type: "text" };
import appJavaScript from "../dist/assets/app.js" with { type: "text" };
import appCss from "../dist/assets/app.css" with { type: "text" };
import favicon from "../dist/favicon.svg" with { type: "text" };

const HOST = "127.0.0.1";
const PORT = 43117;
const APP_URL = `http://${HOST}:${PORT}`;
let lastHeartbeat = Date.now();
let appServer: ReturnType<typeof Bun.serve> | undefined;

function openBrowser() {
  try {
    Bun.spawn(["cmd.exe", "/d", "/s", "/c", "start", "", APP_URL], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
  } catch {
    // The Windows build always has cmd.exe. This keeps cross-platform QA safe.
  }
}

function response(
  body: BodyInit | null,
  contentType: string,
  status = 200,
) {
  return new Response(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": contentType,
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

try {
  appServer = Bun.serve({
    hostname: HOST,
    port: PORT,
    fetch(request) {
      const { pathname } = new URL(request.url);

      if (pathname === "/__heartbeat") {
        lastHeartbeat = Date.now();
        return response(null, "text/plain", 204);
      }

      if (pathname === "/assets/app.js") {
        return response(appJavaScript, "text/javascript; charset=utf-8");
      }

      if (pathname === "/assets/app.css") {
        return response(appCss, "text/css; charset=utf-8");
      }

      if (pathname === "/favicon.svg") {
        return response(favicon, "image/svg+xml; charset=utf-8");
      }

      if (pathname === "/" || pathname === "/index.html") {
        const heartbeatScript =
          '<script>setInterval(()=>fetch("/__heartbeat",{cache:"no-store"}).catch(()=>{}),15000);fetch("/__heartbeat",{cache:"no-store"}).catch(()=>{});</script>';
        return response(
          indexHtml.replace("</body>", `${heartbeatScript}</body>`),
          "text/html; charset=utf-8",
        );
      }

      return response("Not found", "text/plain; charset=utf-8", 404);
    },
  });
} catch {
  openBrowser();
  process.exit(0);
}

openBrowser();

setInterval(() => {
  if (Date.now() - lastHeartbeat > 120_000) {
    process.exit(0);
  }
}, 30_000);
