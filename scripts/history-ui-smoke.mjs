import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

class FakeClassList {
  constructor(element) {
    this.element = element;
    this.values = new Set();
  }

  toggle(name, force) {
    const enabled = force === undefined ? !this.contains(name) : Boolean(force);
    if (enabled) this.values.add(name);
    else this.values.delete(name);
    return enabled;
  }

  contains(name) {
    return this.values.has(name) || this.element.className.split(/\s+/).includes(name);
  }
}

class FakeElement {
  constructor(document, tagName = "div") {
    this.document = document;
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parentElement = undefined;
    this.dataset = {};
    this.style = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = "";
    this.classList = new FakeClassList(this);
    this.hidden = false;
    this.disabled = false;
    this.textContent = "";
    this.value = "";
    this.scrollHeight = 24;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatch(type, properties = {}) {
    const event = {
      type,
      key: undefined,
      metaKey: false,
      ctrlKey: false,
      preventDefault() {},
      ...properties,
    };
    for (const listener of this.listeners.get(type) || []) listener(event);
  }

  click() {
    this.dispatch("click");
  }

  focus() {
    this.document.activeElement = this;
  }

  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
  }

  replaceChildren(...children) {
    for (const child of this.children) child.parentElement = undefined;
    this.children = [];
    this.append(...children);
  }

  contains(candidate) {
    return this === candidate || this.children.some((child) => child.contains(candidate));
  }

  closest(selector) {
    if (selector !== ".history-item") return undefined;
    let candidate = this;
    while (candidate) {
      if (candidate.classList.contains("history-item")) return candidate;
      candidate = candidate.parentElement;
    }
    return undefined;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  requestSubmit() {
    this.dispatch("submit");
  }
}

class FakeDocument {
  constructor(selectors) {
    this.selectors = selectors;
    this.activeElement = undefined;
    this.listeners = new Map();
  }

  querySelector(selector) {
    return this.selectors.get(selector);
  }

  createElement(tagName) {
    return new FakeElement(this, tagName);
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }
}

class FakeEventSource {
  static instance;

  constructor() {
    this.listeners = new Map();
    FakeEventSource.instance = this;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  emit(type) {
    for (const listener of this.listeners.get(type) || []) listener({ type });
  }
}

async function waitFor(description, predicate) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

const selectorNames = [
  "#site-frame",
  "#prompt-form",
  "#prompt-input",
  "#submit-button",
  "#form-message",
  "#active-status",
  "#queue-label",
  "#status-dot",
  "#history-toggle",
  "#history-close",
  "#history-panel",
  "#history-list",
  "#history-empty",
  "#preview-banner",
  "#preview-description",
  "#back-to-live",
];
const selectors = new Map();
const document = new FakeDocument(selectors);
for (const selector of selectorNames) {
  selectors.set(selector, new FakeElement(document, selector === "#prompt-form" ? "form" : "div"));
}

let state = { currentReleaseId: "release-live-1", jobs: [] };
let history = {
  currentReleaseId: "release-live-1",
  historySiteUrl: "https://history.example.test",
  items: [
    {
      jobId: "old-job",
      releaseId: "release-old",
      prompt: "Old generation",
      status: "published",
      publishedAt: "2026-07-21T00:00:00.000Z",
      available: true,
      current: false,
    },
    {
      jobId: "expiring-job",
      releaseId: "release-expiring",
      prompt: "Generation that will expire",
      status: "published",
      publishedAt: "2026-07-21T00:01:00.000Z",
      available: true,
      current: false,
    },
    {
      jobId: "next-job",
      releaseId: "release-next",
      prompt: "Next available generation",
      status: "published_error",
      publishedAt: "2026-07-21T00:02:00.000Z",
      available: true,
      current: false,
    },
    {
      jobId: "expired-current-job",
      releaseId: "release-expired-current",
      prompt: "Unavailable current metadata",
      status: "published",
      publishedAt: "2026-07-21T00:03:00.000Z",
      available: false,
      current: true,
    },
  ],
};
let stateRequests = 0;
let historyRequests = 0;
const fetch = async (url) => {
  if (url === "/api/config") {
    return {
      ok: true,
      json: async () => ({
        publicSiteUrl: "https://live.example.test",
        maxPromptLength: 8_000,
      }),
    };
  }
  if (url === "/api/state") {
    stateRequests += 1;
    return { ok: true, json: async () => structuredClone(state) };
  }
  if (url === "/api/history") {
    historyRequests += 1;
    return { ok: true, json: async () => structuredClone(history) };
  }
  throw new Error(`Unexpected fetch in UI smoke test: ${url}`);
};

const context = vm.createContext({
  Array,
  console,
  document,
  Error,
  EventSource: FakeEventSource,
  fetch,
  Intl,
  JSON,
  Promise,
  setTimeout,
  structuredClone,
  URL,
});
const appSource = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
vm.runInContext(appSource, context, { filename: "public/app.js" });

const historyList = selectors.get("#history-list");
const input = selectors.get("#prompt-input");
const submitButton = selectors.get("#submit-button");
const frame = selectors.get("#site-frame");
const backToLive = selectors.get("#back-to-live");
const historyToggle = selectors.get("#history-toggle");

await waitFor("initial history render", () => historyList.children.length === 4);
const expiredCurrent = historyList.children[3];
assert.equal(expiredCurrent.children[1].children[1].children[0].textContent, "Expired");

historyList.children[0].click();
assert.equal(input.disabled, true);
assert.equal(submitButton.disabled, true);
assert.match(frame.src, /^https:\/\/history\.example\.test\/?\?release=release-old$/);
assert.equal(document.activeElement, backToLive);

state = { currentReleaseId: "release-live-2", jobs: [] };
const priorStateRequests = stateRequests;
const priorHistoryRequests = historyRequests;
FakeEventSource.instance.emit("state_changed");
await waitFor(
  "state and history refresh after SSE",
  () => stateRequests > priorStateRequests && historyRequests > priorHistoryRequests,
);
await new Promise((resolve) => setTimeout(resolve, 0));
assert.match(frame.src, /release=release-old$/);
assert.equal(input.disabled, true);

backToLive.click();
assert.match(frame.src, /^https:\/\/live\.example\.test\/?\?release=release-live-2$/);
assert.equal(input.disabled, false);
assert.equal(submitButton.disabled, false);
assert.equal(document.activeElement, input);

historyToggle.click();
const expiringRow = historyList.children[1];
expiringRow.focus();
history = {
  ...history,
  currentReleaseId: "release-live-2",
  items: history.items.map((item) => item.releaseId === "release-expiring"
    ? { ...item, available: false }
    : item),
};
const refreshBeforeExpiry = historyRequests;
FakeEventSource.instance.emit("state_changed");
await waitFor(
  "history refresh and focus recovery after expiry",
  () => historyRequests > refreshBeforeExpiry &&
    document.activeElement?.dataset.releaseId === "release-next",
);
assert.equal(document.activeElement.dataset.releaseId, "release-next");
assert.equal(historyList.children[1].children[1].children[1].children[0].textContent, "Expired");

console.log("✓ history UI preserves preview state and composer disabling across SSE updates");
console.log("✓ back-to-live uses the newest release and restores composer focus");
console.log("✓ expired rows take status precedence and move focus to an available row");
