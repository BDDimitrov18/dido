const ROOM_TYPES = [
  { id: "33944", name: "Comfy", advertisedPrice: "From €601/mo" },
  { id: "33945", name: "Comfy (Balcony)", advertisedPrice: "From €661/mo" },
  { id: "33946", name: "Comfy (Entresol)", advertisedPrice: "From €635/mo" },
];

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitUntil(predicate, timeoutMs, errorMessage) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await wait(250);
  }
  throw new Error(errorMessage);
}

function visible(element) {
  if (!element) return false;
  const style = getComputedStyle(element);
  return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
}

function findByText(selector, text) {
  return [...document.querySelectorAll(selector)].find((element) =>
    visible(element) && element.textContent.trim().toLowerCase() === text.toLowerCase());
}

async function openWidget() {
  const existingModal = document.querySelector("#yardi-modal");
  if (visible(existingModal)) return existingModal;
  const trigger = findByText("a, button", "Check Availability") ||
    findByText("a, button", "Check availability");
  if (!trigger) throw new Error("The Check Availability control was not found");
  trigger.click();
  return waitUntil(
    () => visible(document.querySelector("#yardi-modal")) && document.querySelector("#yardi-modal"),
    15_000,
    "The booking widget did not open",
  );
}

function closeAvailabilityNotice(modal) {
  const close = modal.querySelector(".modal-error__close") ||
    [...modal.querySelectorAll("button")].find((button) => button.textContent.trim() === "×");
  if (visible(close)) close.click();
}

async function checkRoom(modal, room) {
  closeAvailabilityNotice(modal);
  const input = modal.querySelector(`input[name="room_type"][data-room-id="${room.id}"]`);
  const card = input?.closest("label");
  if (!input || !card) throw new Error(`${room.name} is no longer present in the booking widget`);
  card.click();

  const next = modal.querySelector(".js-yardi-next") || findByText("button", "Next");
  await waitUntil(
    () => next && !next.disabled && next.getAttribute("aria-disabled") !== "true",
    25_000,
    "Cloudflare verification prevented the availability request",
  );
  next.click();

  const result = await waitUntil(() => {
    const text = modal.innerText || "";
    if (/no rooms available at the moment/i.test(text)) {
      return { ...room, status: "unavailable", count: 0 };
    }
    if (/something went wrong|try again|request (?:was )?rejected|forbidden/i.test(text)) {
      throw new Error(`Xior rejected the ${room.name} availability request`);
    }
    const unitSelectors = [
      "[data-unit-id]",
      ".yardi-available-room",
      ".available-room-card",
      ".modal-room-result",
    ];
    const units = unitSelectors.flatMap((selector) => [...modal.querySelectorAll(selector)]).filter(visible);
    if (units.length) return { ...room, status: "available", count: new Set(units).size };
    return null;
  }, 20_000, `Xior did not return a clear result for ${room.name}`);

  closeAvailabilityNotice(modal);
  return result;
}

async function checkAvailability() {
  const modal = await openWidget();
  const rooms = [];
  for (const room of ROOM_TYPES) rooms.push(await checkRoom(modal, room));
  return {
    checkedAt: new Date().toISOString(),
    health: "ok",
    message: rooms.some((room) => room.status === "available")
      ? "One or more room types are available."
      : "Live booking widget checked successfully. No rooms are currently available.",
    rooms,
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "CHECK_AVAILABILITY") return false;
  checkAvailability()
    .then((report) => sendResponse({ ok: true, report }))
    .catch((error) => sendResponse({ ok: false, error: error?.message || "Availability check failed" }));
  return true;
});
