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

let config;
let currentReleaseId;
let eventSource;
let refreshPromise;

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

function renderHistory(jobs) {
  historyList.replaceChildren();
  const recent = [...jobs].reverse();
  historyEmpty.hidden = recent.length > 0;

  for (const job of recent) {
    const item = document.createElement("article");
    item.className = "history-item";

    const marker = document.createElement("span");
    marker.className = "history-marker";
    marker.dataset.status = job.status;
    marker.setAttribute("aria-hidden", "true");

    const body = document.createElement("div");
    const prompt = document.createElement("p");
    prompt.className = "history-prompt";
    prompt.textContent = job.prompt;

    const meta = document.createElement("div");
    meta.className = "history-meta";
    const status = document.createElement("span");
    status.textContent = statusLabel(job.status);
    const time = document.createElement("time");
    time.dateTime = job.finishedAt || job.startedAt || job.createdAt;
    time.textContent = formatTime(time.dateTime);
    meta.append(status, time);
    body.append(prompt, meta);
    item.append(marker, body);
    historyList.append(item);
  }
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

  renderHistory(state.jobs);

  if (config && state.currentReleaseId !== currentReleaseId) {
    currentReleaseId = state.currentReleaseId;
    const siteUrl = new URL(config.publicSiteUrl);
    siteUrl.searchParams.set("release", currentReleaseId);
    frame.src = siteUrl.toString();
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

  submitButton.disabled = true;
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
    submitButton.disabled = false;
  }
});

async function start() {
  try {
    const configResponse = await fetch("/api/config", { cache: "no-store" });
    if (!configResponse.ok) throw new Error("Could not load the control-plane configuration.");
    config = await configResponse.json();
    input.maxLength = config.maxPromptLength;
    await refreshState();

    eventSource = new EventSource("/api/events");
    eventSource.addEventListener("state_changed", () => void refreshState());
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
