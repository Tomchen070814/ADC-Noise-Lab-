import { spawn } from "node:child_process";

const executablePath = process.argv[2];

if (!executablePath) {
  throw new Error("Expected a local QA executable path.");
}

const child = spawn(executablePath, [], {
  stdio: "ignore",
});

const expected = [
  ["/", "text/html", "ADC Noise Lab"],
  ["/assets/app.js", "text/javascript", "√PSD · unit/√Hz"],
  ["/assets/app.css", "text/css", ".spectrum-actionbar"],
  ["/favicon.svg", "image/svg+xml", "<svg"],
];

try {
  let lastError;

  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await fetch("http://127.0.0.1:43117/__heartbeat");
      lastError = undefined;
      break;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  if (lastError) {
    throw lastError;
  }

  for (const [path, contentType, marker] of expected) {
    const response = await fetch(`http://127.0.0.1:43117${path}`);
    const body = await response.text();

    if (!response.ok) {
      throw new Error(`${path} returned ${response.status}.`);
    }

    if (!response.headers.get("content-type")?.startsWith(contentType)) {
      throw new Error(`${path} returned the wrong content type.`);
    }

    if (!body.includes(marker)) {
      throw new Error(`${path} did not contain its expected marker.`);
    }
  }
} finally {
  child.kill("SIGTERM");
}
