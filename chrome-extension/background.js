const PROPERTY_URL = "https://www.xiorstudenthousing.eu/netherlands/eindhoven/kronehoefstraat-student-accommodation/";
const DASHBOARD_REPORT_URL = "http://127.0.0.1:4317/api/report";
const ALARM_NAME = "check-xior-availability";
let checkInProgress = false;

async function waitForTab(tabId, timeoutMs = 45_000) {
  const current = await chrome.tabs.get(tabId);
  if (current.status === "complete") return;
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("Xior page did not finish loading"));
    }, timeoutMs);
    const listener = (updatedTabId, changeInfo) => {
      if (updatedTabId !== tabId || changeInfo.status !== "complete") return;
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function getPropertyTab() {
  const tabs = await chrome.tabs.query({ url: `${PROPERTY_URL}*` });
  if (tabs[0]?.id) {
    await chrome.tabs.reload(tabs[0].id);
    await waitForTab(tabs[0].id);
    return tabs[0].id;
  }
  const tab = await chrome.tabs.create({ url: PROPERTY_URL, active: false });
  await waitForTab(tab.id);
  return tab.id;
}

async function postReport(report) {
  const response = await fetch(DASHBOARD_REPORT_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(report),
  });
  if (!response.ok) throw new Error(`Local dashboard returned HTTP ${response.status}`);
}

async function notifyTransitions(report) {
  if (report.health !== "ok") return;
  const { previousRooms = {} } = await chrome.storage.local.get("previousRooms");
  for (const room of report.rooms) {
    if (room.status === "available" && previousRooms[room.id]?.status === "unavailable") {
      await chrome.notifications.create(`xior-${room.id}-${Date.now()}`, {
        type: "basic",
        iconUrl: "icon-128.png",
        title: "Xior room available",
        message: `${room.name}: ${room.count || "at least one"} available · ${room.advertisedPrice}`,
        priority: 2,
      });
    }
  }
  await chrome.storage.local.set({
    previousRooms: Object.fromEntries(report.rooms.map((room) => [room.id, room])),
    consecutiveFailures: 0,
  });
}

async function recordFailure(error) {
  const stored = await chrome.storage.local.get("consecutiveFailures");
  const consecutiveFailures = (Number(stored.consecutiveFailures) || 0) + 1;
  await chrome.storage.local.set({ consecutiveFailures });
  const report = {
    checkedAt: new Date().toISOString(),
    health: "error",
    message: error?.message || "The coded checker failed.",
    rooms: [],
  };
  await postReport(report).catch(() => {});
  if (consecutiveFailures === 3) {
    await chrome.notifications.create(`xior-monitor-error-${Date.now()}`, {
      type: "basic",
      iconUrl: "icon-128.png",
      title: "Xior monitor needs attention",
      message: `Three checks failed: ${report.message}`,
      priority: 1,
    });
  }
}

async function runCheck() {
  if (checkInProgress) return;
  checkInProgress = true;
  try {
    const tabId = await getPropertyTab();
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const response = await chrome.tabs.sendMessage(tabId, { type: "CHECK_AVAILABILITY" });
    if (!response?.ok) throw new Error(response?.error || "The property tab did not return a result");
    await postReport(response.report);
    await notifyTransitions(response.report);
  } catch (error) {
    await recordFailure(error);
  } finally {
    checkInProgress = false;
  }
}

async function configure() {
  await chrome.alarms.create(ALARM_NAME, { delayInMinutes: 0.1, periodInMinutes: 10 });
}

chrome.runtime.onInstalled.addListener(configure);
chrome.runtime.onStartup.addListener(configure);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) runCheck();
});
chrome.notifications.onClicked.addListener(() => chrome.tabs.create({ url: PROPERTY_URL }));

configure().then(async () => {
  const { initialCheckStarted = false } = await chrome.storage.session.get("initialCheckStarted");
  if (!initialCheckStarted) {
    await chrome.storage.session.set({ initialCheckStarted: true });
    runCheck();
  }
});
