const roomGrid = document.querySelector("#room-grid");
const timeline = document.querySelector("#timeline");

function formatTime(value) {
  if (!value) return "Not checked yet";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "Not checked yet";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function roomStatus(room) {
  if (room.status === "available" || room.available === true) return "available";
  if (room.status === "unavailable" || room.available === false) return "unavailable";
  return "unknown";
}

function renderRooms(rooms) {
  roomGrid.replaceChildren(...rooms.map((room, index) => {
    const status = roomStatus(room);
    const card = document.createElement("article");
    card.className = `room-card ${status}`;
    card.dataset.number = String(index + 1).padStart(2, "0");
    const note = status === "available"
      ? `${room.count ?? "Some"} unit${room.count === 1 ? "" : "s"} detected — open the property page now.`
      : status === "unavailable"
        ? "No rooms detected during the last confirmed check."
        : "Waiting for a confirmed browser check.";
    card.innerHTML = `
      <div class="room-top"><h3 class="room-name"></h3><span class="status-pill"></span></div>
      <p class="price"></p><p class="room-note"></p>`;
    card.querySelector(".room-name").textContent = room.name;
    card.querySelector(".status-pill").textContent = status;
    card.querySelector(".price").textContent = room.advertisedPrice;
    card.querySelector(".room-note").textContent = note;
    return card;
  }));
}

function renderHistory(history = []) {
  if (!history.length) {
    timeline.innerHTML = '<p class="empty">Checks will appear here after the browser-backed monitor runs.</p>';
    return;
  }
  timeline.replaceChildren(...history.slice().reverse().slice(0, 12).map((item) => {
    const row = document.createElement("div");
    row.className = "timeline-row";
    row.innerHTML = '<time></time><span class="dot"></span><div><strong></strong><p class="muted"></p></div>';
    row.querySelector("time").textContent = formatTime(item.checkedAt);
    row.querySelector(".dot").classList.toggle("error", item.health === "error");
    row.querySelector("strong").textContent = item.health === "ok" ? "Availability checked" : "Check needs attention";
    row.querySelector("p").textContent = item.message || "Status recorded.";
    return row;
  }));
}

async function refresh() {
  try {
    const response = await fetch("/api/status", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    document.querySelectorAll("[data-property-link]").forEach((link) => { link.href = data.propertyUrl; });
    document.querySelector("#last-check").textContent = data.health === "ok" ? formatTime(data.checkedAt) : "No confirmed result";
    const healthCard = document.querySelector("#health-card");
    healthCard.classList.toggle("error", data.health === "error");
    document.querySelector("#health-value").textContent = data.health === "ok" ? "Watching normally" : data.health === "error" ? "Check interrupted" : "Starting up";
    document.querySelector("#health-detail").textContent = data.message || `Checking every ${data.intervalMinutes} minutes`;
    renderRooms(data.rooms || []);
    renderHistory(data.history || []);
  } catch (error) {
    document.querySelector("#health-card").classList.add("error");
    document.querySelector("#health-value").textContent = "Dashboard offline";
    document.querySelector("#health-detail").textContent = error.message;
  }
}

await refresh();
setInterval(refresh, 30_000);
