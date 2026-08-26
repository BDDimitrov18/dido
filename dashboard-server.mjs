import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const directory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = directory;
const publicDirectory = path.join(directory, "dashboard");
const runtimeDirectory = process.env.XIOR_RUNTIME_DIR || path.join(repositoryRoot, ".local", "xior-monitor");
const dashboardStatePath = path.join(runtimeDirectory, "dashboard-state.json");
const legacyStatePath = path.join(runtimeDirectory, "state.json");

export const PROPERTY_URL = "https://www.xiorstudenthousing.eu/netherlands/eindhoven/kronehoefstraat-student-accommodation/";
export const ROOM_TYPES = [
  { id: "33944", name: "Comfy", advertisedPrice: "From €601/mo" },
  { id: "33945", name: "Comfy (Balcony)", advertisedPrice: "From €661/mo" },
  { id: "33946", name: "Comfy (Entresol)", advertisedPrice: "From €635/mo" },
];

async function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT" || error instanceof SyntaxError) return fallback;
    throw error;
  }
}

async function writeJsonAtomic(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporaryPath, filePath);
}

export async function getDashboardPayload(statePath = dashboardStatePath) {
  const current = await readJson(statePath);
  if (current) {
    return {
      propertyUrl: PROPERTY_URL,
      intervalMinutes: 10,
      ...current,
      rooms: ROOM_TYPES.map((room) => {
        const result = current.rooms?.find((item) => String(item.id) === room.id);
        return { ...room, status: "unknown", count: null, ...result };
      }),
    };
  }

  const legacy = await readJson(legacyStatePath, {});
  return {
    propertyUrl: PROPERTY_URL,
    intervalMinutes: 10,
    checkedAt: legacy.lastSuccessAt || legacy.lastFailureAt || null,
    health: legacy.lastError ? "error" : "waiting",
    message: legacy.lastError
      ? `The retired headless checker could not reach Xior: ${legacy.lastError}. Waiting for the browser-backed monitor.`
      : "Waiting for the first browser-backed availability check.",
    consecutiveFailures: legacy.consecutiveFailures || 0,
    rooms: ROOM_TYPES.map((room) => ({ ...room, status: "unknown", count: null })),
    history: [],
  };
}

export async function recordDashboardReport(report, statePath = dashboardStatePath) {
  const previous = await readJson(statePath, {});
  const checkedAt = typeof report?.checkedAt === "string" ? report.checkedAt : new Date().toISOString();
  const health = ["ok", "error", "waiting"].includes(report?.health) ? report.health : "error";
  const previousFailures = Number(previous.consecutiveFailures) || 0;
  const consecutiveFailures = health === "ok" ? 0 : previousFailures + 1;
  const rooms = ROOM_TYPES.map((room) => {
    const incoming = report?.rooms?.find((item) => String(item?.id) === room.id);
    const status = health === "ok" && ["available", "unavailable"].includes(incoming?.status)
      ? incoming.status
      : "unknown";
    return {
      ...room,
      status,
      count: status === "unknown" ? null : Math.max(0, Number(incoming?.count) || 0),
    };
  });
  const message = String(report?.message || (health === "ok" ? "Availability checked." : "Check failed."));
  const history = [
    ...(Array.isArray(previous.history) ? previous.history : []),
    { checkedAt, health, message },
  ].slice(-100);
  const state = {
    propertyUrl: PROPERTY_URL,
    checkedAt,
    health,
    message,
    consecutiveFailures,
    rooms,
    history,
    source: "chrome-extension",
  };
  await writeJsonAtomic(statePath, state);
  return state;
}

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

async function readRequestJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw Object.assign(new Error("Payload too large"), { statusCode: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function createDashboardServer(options = {}) {
  const statePath = options.dashboardStatePath || dashboardStatePath;
  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      const origin = request.headers.origin || "";
      const extensionOrigin = origin.startsWith("chrome-extension://") ? origin : null;
      if (url.pathname === "/api/report" && request.method === "OPTIONS") {
        response.writeHead(204, {
          ...(extensionOrigin ? { "access-control-allow-origin": extensionOrigin } : {}),
          "access-control-allow-methods": "POST, OPTIONS",
          "access-control-allow-headers": "content-type",
        });
        response.end();
        return;
      }
      if (url.pathname === "/api/report" && request.method === "POST") {
        if (origin && !extensionOrigin) {
          response.writeHead(403, { "content-type": "application/json; charset=utf-8" });
          response.end(JSON.stringify({ error: "Chrome extension origin required" }));
          return;
        }
        const state = await recordDashboardReport(await readRequestJson(request), statePath);
        response.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          ...(extensionOrigin ? { "access-control-allow-origin": extensionOrigin } : {}),
        });
        response.end(JSON.stringify({ ok: true, checkedAt: state.checkedAt }));
        return;
      }
      if (url.pathname === "/api/status") {
        response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        response.end(JSON.stringify(await getDashboardPayload(statePath)));
        return;
      }
      if (url.pathname === "/health") {
        response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ ok: true }));
        return;
      }

      const requestedPath = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      if (!/^[a-zA-Z0-9._-]+$/.test(requestedPath)) {
        response.writeHead(404).end();
        return;
      }
      const filePath = path.join(publicDirectory, requestedPath);
      const fileStat = await stat(filePath);
      if (!fileStat.isFile()) throw Object.assign(new Error("Not found"), { code: "ENOENT" });
      response.writeHead(200, {
        "content-type": contentTypes[path.extname(filePath)] || "application/octet-stream",
        "cache-control": "no-cache",
      });
      createReadStream(filePath).pipe(response);
    } catch (error) {
      const statusCode = error?.statusCode || (error?.code === "ENOENT" ? 404 : 500);
      response.writeHead(statusCode, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ error: statusCode === 404 ? "Not found" : "Dashboard error" }));
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = process.env.XIOR_DASHBOARD_HOST || "127.0.0.1";
  const port = Number.parseInt(process.env.XIOR_DASHBOARD_PORT || "4317", 10);
  createDashboardServer().listen(port, host, () => {
    console.log(`Xior dashboard: http://${host}:${port}`);
  });
}
