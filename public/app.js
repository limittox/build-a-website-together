const frame = document.querySelector("#site-frame");
const form = document.querySelector("#prompt-form");
const input = document.querySelector("#prompt-input");
const submitButton = document.querySelector("#submit-button");
const formMessage = document.querySelector("#form-message");
const activeStatus = document.querySelector("#active-status");
const queueLabel = document.querySelector("#queue-label");
const statusDot = document.querySelector("#status-dot");
const historyToggle = document.querySelector("#history-toggle");
const historyClose = document.querySelector("#history-close");
const historyPanel = document.querySelector("#history-panel");
const historyList = document.querySelector("#history-list");
const historyEmpty = document.querySelector("#history-empty");
const previewBanner = document.querySelector("#preview-banner");
const previewDescription = document.querySelector("#preview-description");
const backToLive = document.querySelector("#back-to-live");

let config;
let currentReleaseId;
let eventSource;
let refreshPromise;
let historyResponse;
let previewedItem;
let submitting = false;

function shortPrompt(prompt, maximum = 74) {
  return prompt.length > maximum ? `${prompt.slice(0, maximum - 1)}…` : prompt;
}

function formatTime(value) {
  if (!value) return "waiting";
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function statusLabel(status) {
  return {
    queued: "Queued",
    running: "Building",
    published: "Published",
    published_error: "Published error",
  }[status] || status;
}

function setConnectionState(state) {
  statusDot.dataset.state = state;
}

function syncComposer() {
  const disabled = submitting || Boolean(previewedItem);
  input.disabled = Boolean(previewedItem);
  submitButton.disabled = disabled;
  if (previewedItem) {
    formMessage.textContent = "Return to live before prompting a new change.";
  }
}

function enterHistoryPreview(item) {
  if (!historyResponse || !item.available) return;
  previewedItem = item;
  const url = new URL(historyResponse.historySiteUrl);
  url.searchParams.set("release", item.releaseId);
  frame.src = url.toString();
  previewDescription.textContent =
    `${formatTime(item.publishedAt)} · ${shortPrompt(item.prompt, 90)}`;
  previewBanner.hidden = false;
  renderHistory(historyResponse.items);
  syncComposer();
  backToLive.focus();
}

function exitHistoryPreview() {
  previewedItem = undefined;
  previewBanner.hidden = true;
  const siteUrl = new URL(config.publicSiteUrl);
  siteUrl.searchParams.set("release", currentReleaseId);
  frame.src = siteUrl.toString();
  formMessage.textContent = "Every build goes live automatically.";
  if (historyResponse) renderHistory(historyResponse.items);
  syncComposer();
  input.focus();
}

function renderHistory(items) {
  const activeItem = document.activeElement?.closest?.(".history-item");
  const focusedReleaseId = activeItem && historyList.contains(activeItem)
    ? activeItem.dataset.releaseId
    : undefined;
  const focusedIndex = focusedReleaseId
    ? Array.from(historyList.children).indexOf(activeItem)
    : -1;
  let focusTarget;
  const availableRows = [];
  historyList.replaceChildren();
  historyEmpty.textContent = "Published generations will appear here.";
  historyEmpty.hidden = items.length > 0;

  for (const historyItem of items) {
    const item = document.createElement(historyItem.available ? "button" : "article");
    item.className = "history-item";
    item.dataset.releaseId = historyItem.releaseId;
    item.classList.toggle("is-expired", !historyItem.available);
    item.classList.toggle("is-current", historyItem.current);
    item.classList.toggle("is-selected", previewedItem?.releaseId === historyItem.releaseId);
    if (historyItem.available) {
      item.type = "button";
      item.setAttribute(
        "aria-pressed",
        String(previewedItem?.releaseId === historyItem.releaseId),
      );
      item.addEventListener("click", () => {
        setHistoryOpen(false);
        enterHistoryPreview(historyItem);
      });
      if (historyItem.releaseId === focusedReleaseId) focusTarget = item;
      availableRows.push({ index: historyList.children.length, item });
    }

    const marker = document.createElement("span");
    marker.className = "history-marker";
    marker.dataset.status = !historyItem.available
      ? "expired"
      : historyItem.current
        ? "live"
        : historyItem.status;
    marker.setAttribute("aria-hidden", "true");

    const body = document.createElement("div");
    const prompt = document.createElement("p");
    prompt.className = "history-prompt";
    prompt.textContent = historyItem.prompt;

    const meta = document.createElement("div");
    meta.className = "history-meta";
    const status = document.createElement("span");
    status.textContent = !historyItem.available
      ? "Expired"
      : historyItem.current
        ? "Live"
        : statusLabel(historyItem.status);
    const time = document.createElement("time");
    time.className = "history-time";
    time.dateTime = historyItem.publishedAt;
    time.textContent = formatTime(time.dateTime);
    meta.append(status, time);
    if (historyItem.available) {
      const action = document.createElement("span");
      action.className = "history-action";
      action.textContent = "View";
      meta.append(action);
    }
    body.append(prompt, meta);
    item.append(marker, body);
    historyList.append(item);
  }

  if (!focusTarget && focusedReleaseId) {
    focusTarget = availableRows.find((row) => row.index >= focusedIndex)?.item ??
      [...availableRows].reverse().find((row) => row.index < focusedIndex)?.item ??
      historyClose;
  }
  focusTarget?.focus();
}

async function refreshHistory() {
  const response = await fetch("/api/history", { cache: "no-store" });
  if (!response.ok) throw new Error("History is temporarily unavailable.");
  historyResponse = await response.json();
  renderHistory(historyResponse.items);
}

function showHistoryError(error) {
  historyResponse = undefined;
  historyList.replaceChildren();
  historyEmpty.hidden = false;
  historyEmpty.textContent = error instanceof Error
    ? error.message
    : "History is temporarily unavailable.";
}

function renderState(state) {
  const running = state.jobs.find((job) => job.status === "running");
  const queued = state.jobs.filter((job) => job.status === "queued");

  if (running) {
    queueLabel.textContent = queued.length ? `Building · ${queued.length} queued` : "Building";
    activeStatus.textContent = `Now building: ${shortPrompt(running.prompt)}`;
    setConnectionState("building");
  } else if (queued.length) {
    queueLabel.textContent = `${queued.length} queued`;
    activeStatus.textContent = "The next change is about to begin.";
    setConnectionState("building");
  } else {
    queueLabel.textContent = "Ready";
    activeStatus.textContent = "Say what should happen next.";
    setConnectionState("ready");
  }

  if (config && state.currentReleaseId !== currentReleaseId) {
    currentReleaseId = state.currentReleaseId;
    if (!previewedItem) {
      const siteUrl = new URL(config.publicSiteUrl);
      siteUrl.searchParams.set("release", currentReleaseId);
      frame.src = siteUrl.toString();
    }
  }
}

async function refreshState() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = fetch("/api/state", { cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) throw new Error("Could not load the shared queue.");
      renderState(await response.json());
    })
    .finally(() => {
      refreshPromise = undefined;
    });
  return refreshPromise;
}

function resizeInput() {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
}

function setHistoryOpen(open) {
  historyPanel.classList.toggle("is-open", open);
  historyPanel.setAttribute("aria-hidden", String(!open));
  historyToggle.setAttribute("aria-expanded", String(open));
  if (open) historyClose.focus();
}

historyToggle.addEventListener("click", () => {
  setHistoryOpen(!historyPanel.classList.contains("is-open"));
});
historyClose.addEventListener("click", () => setHistoryOpen(false));
backToLive.addEventListener("click", exitHistoryPreview);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && historyPanel.classList.contains("is-open")) {
    setHistoryOpen(false);
    historyToggle.focus();
  }
});

input.addEventListener("input", resizeInput);
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    form.requestSubmit();
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const prompt = input.value.trim();
  if (!prompt) return;

  submitting = true;
  syncComposer();
  formMessage.textContent = "Adding your change to the shared queue…";
  try {
    const response = await fetch("/api/prompts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "The prompt could not be queued.");

    input.value = "";
    resizeInput();
    input.focus();
    formMessage.textContent = payload.queuePosition > 1
      ? `Queued in position ${payload.queuePosition}. It will publish automatically.`
      : "Your build is next and will publish automatically.";
    await refreshState();
  } catch (error) {
    formMessage.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    submitting = false;
    syncComposer();
  }
});

async function start() {
  try {
    const configResponse = await fetch("/api/config", { cache: "no-store" });
    if (!configResponse.ok) throw new Error("Could not load the control-plane configuration.");
    config = await configResponse.json();
    input.maxLength = config.maxPromptLength;
    await refreshState();
    await refreshHistory().catch(showHistoryError);

    eventSource = new EventSource("/api/events");
    eventSource.addEventListener("state_changed", () => {
      void refreshState();
      void refreshHistory().catch(showHistoryError);
    });
    eventSource.onopen = () => {
      void refreshState();
    };
    eventSource.onerror = () => {
      setConnectionState("offline");
      queueLabel.textContent = "Reconnecting";
    };
  } catch (error) {
    setConnectionState("offline");
    queueLabel.textContent = "Offline";
    formMessage.textContent = error instanceof Error ? error.message : String(error);
  }
}

void start();
