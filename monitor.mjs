import { chromium } from "playwright-core";
import { constants as fsConstants } from "node:fs";
import { access, appendFile, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const PROPERTY_URL =
  "https://www.xiorstudenthousing.eu/netherlands/eindhoven/kronehoefstraat-student-accommodation/";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = scriptDirectory;
const runtimeDirectory = process.env.XIOR_RUNTIME_DIR ||
  path.join(repositoryRoot, ".local", "xior-monitor");
const statePath = path.join(runtimeDirectory, "state.json");
const logPath = path.join(runtimeDirectory, "monitor.log");
const lockPath = path.join(runtimeDirectory, "monitor.lock");
const profilePath = path.join(runtimeDirectory, "chrome-profile");
const dryRun = process.argv.includes("--dry-run");
const jsonOutput = process.argv.includes("--json");
const headless = process.env.XIOR_HEADLESS !== "false";

const LOCK_STALE_MS = 15 * 60_000;
const verificationWaitMs = Math.min(
  300_000,
  Math.max(10_000, Number.parseInt(process.env.XIOR_VERIFICATION_WAIT_MS || "10000", 10) || 10_000),
);

function nowIso() {
  return new Date().toISOString();
}

async function log(level, message, details = undefined) {
  const entry = { timestamp: nowIso(), level, message, ...(details ? { details } : {}) };
  await appendFile(logPath, `${JSON.stringify(entry)}\n`, "utf8");
  if (jsonOutput) console.log(JSON.stringify(entry));
  else console.log(`[${entry.timestamp}] ${level.toUpperCase()} ${message}`);
}

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
}

async function writeJsonAtomic(filePath, value) {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporaryPath, filePath);
}

async function acquireLock() {
  try {
    const handle = await open(lockPath, "wx", 0o600);
    await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: nowIso() }));
    await handle.close();
    return true;
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    const lock = await readJson(lockPath, {});
    const age = Date.now() - Date.parse(lock.createdAt || 0);
    if (Number.isFinite(age) && age > LOCK_STALE_MS) {
      await rm(lockPath, { force: true });
      return acquireLock();
    }
    return false;
  }
}

function escapeAppleScript(value) {
  return String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function notifyMac(title, body) {
  const script = `display notification "${escapeAppleScript(body)}" with title "${escapeAppleScript(title)}"`;
  const result = spawnSync("/usr/bin/osascript", ["-e", script], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr?.trim() || "macOS notification failed");
  }
}

async function notifyTelegram(body) {
  const token = process.env.XIOR_TELEGRAM_BOT_TOKEN;
  const chatId = process.env.XIOR_TELEGRAM_CHAT_ID;
  if (!token && !chatId) return false;
  if (!token || !chatId) {
    throw new Error("Both XIOR_TELEGRAM_BOT_TOKEN and XIOR_TELEGRAM_CHAT_ID are required");
  }
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: `${body}\n${PROPERTY_URL}`,
      disable_web_page_preview: false,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Telegram returned HTTP ${response.status}`);
  return true;
}

async function sendNotification(title, body) {
  if (dryRun) {
    await log("info", `Dry-run notification: ${title}: ${body}`);
    return;
  }
  const errors = [];
  try {
    notifyMac(title, body);
  } catch (error) {
    errors.push(`macOS: ${error.message}`);
  }
  try {
    await notifyTelegram(body);
  } catch (error) {
    errors.push(`Telegram: ${error.message}`);
  }
  if (errors.length) await log("warn", "Some notification channels failed", { errors });
}

function normalizeUnits(units) {
  if (!Array.isArray(units)) return [];
  return units.map((unit) => ({
    id: String(unit.id ?? unit.unit_id ?? unit.UnitId ?? unit.code ?? unit.name ?? "unknown"),
    name: String(unit.name ?? unit.unit_name ?? unit.UnitName ?? unit.description ?? "Available room"),
    price: unit.price ?? unit.rent ?? unit.monthly_rent ?? null,
    url: unit.url ?? unit.booking_url ?? null,
  }));
}

export function summarizeAvailabilityResponse(payload, roomTypes, selectedRoomId) {
  if (!payload || payload.success !== true) {
    const message = payload?.data?.message || "Availability request was rejected";
    return { error: message, results: {} };
  }

  const data = payload.data || {};
  const counts = data.availability_by_room_type || data.availabilityByRoomType || {};
  const results = {};
  for (const room of roomTypes) {
    if (counts[room.id] != null) {
      const count = Number.parseInt(counts[room.id], 10);
      results[room.id] = { ...room, available: count > 0, count, units: [] };
    }
  }

  const units = normalizeUnits(data.units);
  results[selectedRoomId] = {
    ...roomTypes.find((room) => room.id === selectedRoomId),
    available: units.length > 0,
    count: units.length,
    units,
  };
  return { results };
}

export function computeTransitions(previousResults, currentResults) {
  const transitions = [];
  for (const current of Object.values(currentResults)) {
    const previous = previousResults?.[current.id];
    if (current.available && (!previous || !previous.available)) {
      transitions.push({ type: "available", room: current });
    } else if (previous?.available && !current.available) {
      transitions.push({ type: "unavailable", room: current });
    }
  }
  return transitions;
}

async function findChromeExecutable() {
  const candidates = [
    process.env.XIOR_CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Try the next installed browser.
    }
  }
  throw new Error("Google Chrome or Chromium was not found");
}

async function dismissCookies(page) {
  const reject = page.getByRole("button", { name: "Reject All", exact: true });
  if (await reject.isVisible().catch(() => false)) await reject.click();
}

async function openAvailabilityModal(page) {
  await page.getByRole("link", { name: "Check Availability", exact: true }).first().click();
  await page.locator("#yardi-modal").waitFor({ state: "visible", timeout: 15_000 });
  await page.locator('input[name="room_type"]').first().waitFor({ state: "visible", timeout: 15_000 });
}

async function closeInlineError(page) {
  const close = page.locator("#yardi-modal .modal-error__close");
  if (await close.isVisible().catch(() => false)) await close.click();
}

async function waitForNextButton(page) {
  const next = page.locator("#yardi-modal .js-yardi-next");
  const deadline = Date.now() + verificationWaitMs;
  while (Date.now() < deadline) {
    if (await next.isEnabled().catch(() => false)) return next;
    await page.waitForTimeout(250);
  }
  const challengeFrames = await page.locator("iframe[src*='challenges.cloudflare.com']").count();
  if (challengeFrames > 0) {
    throw new Error("Cloudflare verification requires interaction; run npm run setup");
  }
  throw new Error("Availability button remained disabled");
}

async function requestRoomAvailability(page, room) {
  await closeInlineError(page);
  const input = page.locator(`input[name="room_type"][data-room-id="${room.id}"]`);
  await input.locator("xpath=..").click();
  const next = await waitForNextButton(page);

  const responsePromise = page.waitForResponse((response) => {
    if (!response.url().includes("/wp-admin/admin-ajax.php")) return false;
    const postData = response.request().postData() || "";
    return postData.includes("action=yardi_room_availability");
  }, { timeout: 30_000 });

  await next.click();
  const response = await responsePromise;
  if (response.status() === 403) throw new Error("Cloudflare rejected the availability request (HTTP 403)");
  if (!response.ok()) throw new Error(`Availability endpoint returned HTTP ${response.status()}`);
  return response.json();
}

async function checkAvailability() {
  const executablePath = await findChromeExecutable();
  const context = await chromium.launchPersistentContext(profilePath, {
    executablePath,
    headless,
    locale: "en-US",
    viewport: { width: 1280, height: 900 },
  });

  try {
    const page = context.pages()[0] || await context.newPage();
    page.setDefaultTimeout(15_000);
    const navigation = await page.goto(PROPERTY_URL, {
      waitUntil: "domcontentloaded",
      timeout: 45_000,
    });
    if (!navigation?.ok()) {
      throw new Error(`Property page returned HTTP ${navigation?.status() ?? "unknown"}`);
    }
    await dismissCookies(page);
    await openAvailabilityModal(page);

    const roomTypes = await page.locator('input[name="room_type"]').evaluateAll((inputs) =>
      inputs.map((input) => {
        const card = input.closest("label");
        return {
          id: input.dataset.roomId,
          value: input.value,
          name: card?.querySelector(".modal-room-name")?.textContent?.trim() || input.value,
          advertisedPrice: card?.querySelector(".modal-room-price")?.textContent?.trim() || null,
        };
      }).filter((room) => room.id));

    if (!roomTypes.length) throw new Error("No room types were found; the page structure may have changed");

    const results = {};
    for (const room of roomTypes) {
      if (results[room.id]?.count != null) continue;
      const payload = await requestRoomAvailability(page, room);
      const summary = summarizeAvailabilityResponse(payload, roomTypes, room.id);
      if (summary.error) throw new Error(summary.error);
      Object.assign(results, summary.results);
    }

    for (const room of roomTypes) {
      if (!results[room.id]) {
        results[room.id] = { ...room, available: false, count: 0, units: [] };
      }
    }
    return results;
  } finally {
    await context.close();
  }
}

async function run() {
  await mkdir(runtimeDirectory, { recursive: true, mode: 0o700 });
  if (!await acquireLock()) {
    await log("info", "Another availability check is still running; skipped");
    return;
  }

  const previous = await readJson(statePath, {
    consecutiveFailures: 0,
    results: {},
  });

  try {
    const results = await checkAvailability();
    const transitions = computeTransitions(previous.results, results);

    for (const transition of transitions) {
      if (transition.type === "available") {
        const room = transition.room;
        await sendNotification(
          "Xior room available",
          `${room.name}: ${room.count} available${room.advertisedPrice ? ` (${room.advertisedPrice})` : ""}`);
      } else {
        await sendNotification("Xior availability changed", `${transition.room.name} is no longer available`);
      }
    }

    const firstSuccessfulRun = !previous.lastSuccessAt;
    await writeJsonAtomic(statePath, {
      lastSuccessAt: nowIso(),
      consecutiveFailures: 0,
      results,
    });
    await log("info", firstSuccessfulRun ? "Availability baseline recorded" : "Availability check completed", {
      rooms: Object.values(results).map(({ id, name, available, count }) => ({ id, name, available, count })),
      transitions: transitions.map(({ type, room }) => ({ type, room: room.name })),
    });
  } catch (error) {
    const consecutiveFailures = (previous.consecutiveFailures || 0) + 1;
    await writeJsonAtomic(statePath, {
      ...previous,
      lastFailureAt: nowIso(),
      consecutiveFailures,
      lastError: error.message,
    });
    await log("error", "Availability check failed", { error: error.message, consecutiveFailures });
    if (consecutiveFailures === 3) {
      await sendNotification("Xior monitor needs attention", `Three checks failed: ${error.message}`);
    }
    process.exitCode = 1;
  } finally {
    await rm(lockPath, { force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await run();
}
