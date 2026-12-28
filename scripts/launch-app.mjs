import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
const port = Number(process.env.PORT || 3000);
const url = `http://localhost:${port}`;
const forceRebuild = process.argv.includes("--rebuild");
const buildIdPath = path.join(rootDir, ".next", "BUILD_ID");

if (forceRebuild || !fs.existsSync(buildIdPath)) {
  console.log("[VTC] Building production bundle...");
  const build = spawnSync(
    process.platform === "win32" ? "npm.cmd" : "npm",
    ["run", "build"],
    { cwd: rootDir, stdio: "inherit", shell: process.platform === "win32" }
  );
  if (build.status !== 0) {
    process.exit(build.status ?? 1);
  }
}

console.log(`[VTC] Starting unified server at ${url} ...`);
const nextBin = path.join(rootDir, "node_modules", ".bin", process.platform === "win32" ? "next.cmd" : "next");
const child = spawn(nextBin, ["start", "-p", String(port)], {
  cwd: rootDir,
  stdio: "inherit",
  shell: process.platform === "win32",
});

function openBrowser(targetUrl) {
  if (process.platform === "win32") {
    spawn("cmd", ["/c", "start", "", targetUrl], {
      detached: true,
      stdio: "ignore",
    }).unref();
  } else if (process.platform === "darwin") {
    spawn("open", [targetUrl], { detached: true, stdio: "ignore" }).unref();
  } else {
    spawn("xdg-open", [targetUrl], { detached: true, stdio: "ignore" }).unref();
  }
}

async function waitAndOpen() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/status`, {
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        console.log(`[VTC] Ready! Opening ${url}`);
        openBrowser(url);
        return;
      }
    } catch {
      // Server still booting
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  console.log(`[VTC] Server did not respond within 30s — open ${url} manually.`);
}

void waitAndOpen();

const shutdown = () => {
  if (!child.killed) {
    child.kill("SIGTERM");
  }
  process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
child.on("exit", (code) => {
  process.exit(code ?? 0);
});
