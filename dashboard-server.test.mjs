import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDashboardServer } from "./dashboard-server.mjs";

test("dashboard serves its health and status APIs", async (context) => {
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), "xior-dashboard-test-"));
  const statePath = path.join(tempDirectory, "dashboard-state.json");
  const server = createDashboardServer({ dashboardStatePath: statePath });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => server.close());
  context.after(() => rm(tempDirectory, { recursive: true, force: true }));
  const { port } = server.address();

  const health = await fetch(`http://127.0.0.1:${port}/health`).then((response) => response.json());
  assert.deepEqual(health, { ok: true });

  const status = await fetch(`http://127.0.0.1:${port}/api/status`).then((response) => response.json());
  assert.equal(status.intervalMinutes, 10);
  assert.equal(status.rooms.length, 3);
  assert.ok(status.rooms.every((room) => room.id && room.name && room.advertisedPrice));

  const reportResponse = await fetch(`http://127.0.0.1:${port}/api/report`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      checkedAt: "2026-08-20T21:30:00Z",
      health: "ok",
      message: "No rooms available.",
      rooms: status.rooms.map((room) => ({ id: room.id, status: "unavailable", count: 0 })),
    }),
  });
  assert.equal(reportResponse.status, 200);
  const saved = JSON.parse(await readFile(statePath, "utf8"));
  assert.equal(saved.health, "ok");
  assert.ok(saved.rooms.every((room) => room.status === "unavailable"));
});
