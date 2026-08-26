import assert from "node:assert/strict";
import test from "node:test";
import { computeTransitions, summarizeAvailabilityResponse } from "./monitor.mjs";

const rooms = [
  { id: "1", name: "Comfy" },
  { id: "2", name: "Balcony" },
];

test("summarizes the selected room units and cross-room counts", () => {
  const summary = summarizeAvailabilityResponse({
    success: true,
    data: {
      availability_by_room_type: { "1": 1, "2": 0 },
      units: [{ unit_id: "A-1", unit_name: "Studio A-1", rent: 700 }],
    },
  }, rooms, "1");

  assert.equal(summary.results["1"].available, true);
  assert.equal(summary.results["1"].units[0].name, "Studio A-1");
  assert.equal(summary.results["2"].available, false);
});

test("detects availability transitions without repeating unchanged notifications", () => {
  const previous = {
    "1": { id: "1", name: "Comfy", available: false },
    "2": { id: "2", name: "Balcony", available: true },
  };
  const current = {
    "1": { id: "1", name: "Comfy", available: true, count: 1 },
    "2": { id: "2", name: "Balcony", available: false, count: 0 },
  };

  assert.deepEqual(computeTransitions(previous, current).map((item) => item.type), [
    "available",
    "unavailable",
  ]);
  assert.deepEqual(computeTransitions(current, current), []);
});
