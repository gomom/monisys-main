// MoniSys Browser Monitor — Background Service Worker v2.0
const STORAGE_KEYS = {
  CONFIG: "monisys_config",
  QUEUE: "monisys_queue",
  STATS: "monisys_stats",
};

const FLUSH_ALARM = "monisys_flush";
const FLUSH_INTERVAL_MINUTES = 1;
const MAX_QUEUE = 1000;

// ── Dedup for file uploads ──
const recentUploads = new Map();
const DEDUP_MS = 5000;

function isDuplicate(fileName, url) {
  const key = `${fileName}|${url}`;
  const now = Date.now();
  if (recentUploads.has(key) && now - recentUploads.get(key) < DEDUP_MS) return true;
  recentUploads.set(key, now);
  if (recentUploads.size > 200) {
    for (const [k, v] of recentUploads) {
      if (now - v > DEDUP_MS) recentUploads.delete(k);
    }
  }
  return false;
}

// ── Active tab time tracking ──
let activeTabId = null;
let activeTabStart = null;
let activeTabUrl = "";
let activeTabTitle = "";
let activeTabDomain = "";
let isUserIdle = false;

// Site time accumulator: domain -> { seconds, url, title, visits }
const siteTimeMap = new Map();

function extractDomain(url) {
  try {
    if (!url || url.startsWith("chrome") || url.startsWith("edge") || url.startsWith("about") || url.startsWith("chrome-extension")) return null;
    return new URL(url).hostname.replace(/^www\./, "");
  } catch { return null; }
}

// ── Search query extraction ──
const SEARCH_ENGINES = {
  "google.com/search": "q",
  "bing.com/search": "q",
  "duckduckgo.com/": "q",
  "yahoo.com/search": "p",
  "search.yahoo.com": "p",
  "ecosia.org/search": "q",
  "startpage.com/search": "query",
  "yandex.com/search": "text",
  "baidu.com/s": "wd",
  "ask.com/web": "q",
  "brave.com/search": "q",
  "search.brave.com": "q",
  "youtube.com/results": "search_query",
  "amazon.com/s": "k",
  "reddit.com/search": "q",
  "github.com/search": "q",
  "stackoverflow.com/search": "q",
  "twitter.com/search": "q",
  "x.com/search": "q",
  "linkedin.com/search": "keywords",
  "pinterest.com/search": "q",
  "ebay.com/sch": "_nkw",
};
let lastSearchQuery = "";

function extractSearchQuery(url) {
  try {
    const parsed = new URL(url);
    const hostPath = parsed.hostname.replace(/^www\./, "") + parsed.pathname;
    for (const [pattern, param] of Object.entries(SEARCH_ENGINES)) {
      if (hostPath.includes(pattern)) {
        const query = parsed.searchParams.get(param);
        if (query && query.trim()) {
          const engine = pattern.split(".")[0].split("/")[0];
          return { query: query.trim(), engine };
        }
      }
    }
  } catch {}
  return null;
}

function checkAndQueueSearch(url, title) {
  const result = extractSearchQuery(url);
  if (!result) return;
  // Dedup consecutive identical queries
  if (result.query === lastSearchQuery) return;
  lastSearchQuery = result.query;
  queueEvent({
    type: "search_query",
    ts: Date.now(),
    query: result.query,
    engine: result.engine,
    url,
    title,
    domain: extractDomain(url) || "",
  });
}

function flushActiveTabTime() {
  if (!activeTabId || !activeTabStart || isUserIdle) return;
  const now = Date.now();
  const elapsed = Math.round((now - activeTabStart) / 1000);
  activeTabStart = now;
  if (elapsed <= 0 || elapsed > 3600) return; // sanity
  const domain = activeTabDomain;
  if (!domain) return;
  const existing = siteTimeMap.get(domain) || { seconds: 0, url: activeTabUrl, title: activeTabTitle, visits: 0 };
  existing.seconds += elapsed;
  existing.url = activeTabUrl;
  existing.title = activeTabTitle;
  siteTimeMap.set(domain, existing);
}

// ── Queue event ──
async function queueEvent(event) {
  const { QUEUE, STATS } = STORAGE_KEYS;
  const data = await chrome.storage.local.get([QUEUE, STATS]);
  const queue = data[QUEUE] || [];
  const stats = data[STATS] || { total: 0, sent: 0, errors: 0 };
  queue.push(event);
  stats.total++;
  if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
  await chrome.storage.local.set({ [QUEUE]: queue, [STATS]: stats });
}

// ── Tab tracking ──
const recentTabEvents = new Map(); // key -> ts (dedup tab events)
function tabDedup(key) {
  const now = Date.now();
  if (recentTabEvents.has(key) && now - recentTabEvents.get(key) < 2000) return true;
  recentTabEvents.set(key, now);
  if (recentTabEvents.size > 100) {
    for (const [k, v] of recentTabEvents) {
      if (now - v > 5000) recentTabEvents.delete(k);
    }
  }
  return false;
}

// Tab created
chrome.tabs.onCreated.addListener(async (tab) => {
  const url = tab.pendingUrl || tab.url || "";
  const domain = extractDomain(url);
  if (!domain) return;
  queueEvent({
    type: "tab_open",
    ts: Date.now(),
    url,
    title: tab.title || "",
    domain,
  });
});

// Tab removed
chrome.tabs.onRemoved.addListener(async (tabId, removeInfo) => {
  // Flush time if this was the active tab
  if (tabId === activeTabId) {
    flushActiveTabTime();
    activeTabId = null;
    activeTabStart = null;
  }
  queueEvent({
    type: "tab_close",
    ts: Date.now(),
    tabId,
  });
});

// Tab activated (switched to)
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  flushActiveTabTime();
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    const url = tab.url || "";
    const domain = extractDomain(url);
    activeTabId = tab.id;
    activeTabStart = Date.now();
    activeTabUrl = url;
    activeTabTitle = tab.title || "";
    activeTabDomain = domain || "";

    if (domain && !tabDedup(`switch-${domain}`)) {
      queueEvent({
        type: "tab_switch",
        ts: Date.now(),
        url,
        title: tab.title || "",
        domain,
      });
    }
  } catch {}
});

// Navigation completed (page fully loaded — captures URL changes within same tab)
chrome.webNavigation.onCompleted.addListener(async (details) => {
  if (details.frameId !== 0) return; // only main frame
  const url = details.url || "";
  const domain = extractDomain(url);
  if (!domain) return;

  // Update active tab tracking
  if (details.tabId === activeTabId) {
    flushActiveTabTime();
    activeTabUrl = url;
    activeTabDomain = domain;
    activeTabStart = Date.now();
  }

  try {
    const tab = await chrome.tabs.get(details.tabId);
    const title = tab.title || "";
    activeTabTitle = title;

    // Record visit
    const entry = siteTimeMap.get(domain) || { seconds: 0, url, title, visits: 0 };
    entry.visits++;
    entry.url = url;
    entry.title = title;
    siteTimeMap.set(domain, entry);

    queueEvent({
      type: "page_visit",
      ts: Date.now(),
      url,
      title,
      domain,
    });
    checkAndQueueSearch(url, title);
  } catch {}
});

// SPA navigations — catch pushState/replaceState URL changes (Gmail, YouTube, Twitter, etc.)
chrome.webNavigation.onHistoryStateUpdated.addListener(async (details) => {
  if (details.frameId !== 0) return;
  const url = details.url || "";
  const domain = extractDomain(url);
  if (!domain) return;

  // Dedup: if same URL as current active tab, skip
  if (url === activeTabUrl) return;

  if (details.tabId === activeTabId) {
    flushActiveTabTime();
    activeTabUrl = url;
    activeTabDomain = domain;
    activeTabStart = Date.now();
  }

  try {
    const tab = await chrome.tabs.get(details.tabId);
    const title = tab.title || "";
    activeTabTitle = title;

    const entry = siteTimeMap.get(domain) || { seconds: 0, url, title, visits: 0 };
    entry.visits++;
    entry.url = url;
    entry.title = title;
    siteTimeMap.set(domain, entry);

    if (!tabDedup(`spa-${url}`)) {
      queueEvent({
        type: "page_visit",
        ts: Date.now(),
        url,
        title,
        domain,
      });
    }
    checkAndQueueSearch(url, title);
  } catch {}
});

// Also capture reference fragment changes (some SPAs use hash routing)
chrome.webNavigation.onReferenceFragmentUpdated.addListener(async (details) => {
  if (details.frameId !== 0) return;
  const url = details.url || "";
  const domain = extractDomain(url);
  if (!domain || url === activeTabUrl) return;

  if (details.tabId === activeTabId) {
    flushActiveTabTime();
    activeTabUrl = url;
    activeTabDomain = domain;
    activeTabStart = Date.now();
  }

  try {
    const tab = await chrome.tabs.get(details.tabId);
    const title = tab.title || "";
    activeTabTitle = title;

    if (!tabDedup(`hash-${url}`)) {
      queueEvent({
        type: "page_visit",
        ts: Date.now(),
        url,
        title,
        domain,
      });
    }
    checkAndQueueSearch(url, title);
  } catch {}
});

// Idle detection — pause time tracking when user is idle
chrome.idle.setDetectionInterval(60); // 60s idle threshold
chrome.idle.onStateChanged.addListener((state) => {
  if (state === "idle" || state === "locked") {
    flushActiveTabTime();
    isUserIdle = true;
  } else {
    isUserIdle = false;
    activeTabStart = Date.now();
  }
});

// ── Flush queue to backend ──
async function flushQueue() {
  const { CONFIG, QUEUE, STATS } = STORAGE_KEYS;
  const data = await chrome.storage.local.get([CONFIG, QUEUE, STATS]);
  const config = data[CONFIG];
  const queue = data[QUEUE] || [];
  const stats = data[STATS] || { total: 0, sent: 0, errors: 0 };

  if (!config?.ingestUrl || !config?.apiKey || !config?.deviceId || queue.length === 0) return;

  // Flush active tab time before sending
  flushActiveTabTime();

  // Build events
  const events = [];

  for (const e of queue) {
    if (e.type === "search_query") {
      events.push({
        type: "search_query",
        ts: Math.floor(e.ts / 1000),
        data: {
          query: e.query,
          engine: e.engine,
          url: e.url || "",
          domain: e.domain || "",
          title: e.title || "",
          browser: "chrome",
          source: "chrome_extension",
          message: `Searched "${e.query}" on ${e.engine}`,
        },
      });
    } else if (e.type === "tab_open" || e.type === "tab_close" || e.type === "tab_switch" || e.type === "page_visit") {
      events.push({
        type: "web_activity",
        ts: Math.floor(e.ts / 1000),
        data: {
          url: e.url || "",
          domain: e.domain || "",
          title: e.title || "",
          action: e.type,
          source: "chrome_extension",
          browser: "chrome",
          message: e.type === "page_visit"
            ? `Visited: ${e.domain || e.url}`
            : e.type === "tab_open"
            ? `Tab opened: ${e.domain || ""}`
            : e.type === "tab_close"
            ? "Tab closed"
            : `Switched to: ${e.domain || ""}`,
        },
      });
    } else if (e.type === "file_download") {
      events.push({
        type: "file",
        ts: Math.floor(e.ts / 1000),
        data: {
          action: "downloaded",
          path: e.fileName,
          file_name: e.fileName,
          file_size: e.fileSize,
          file_type: e.fileType,
          source_url: e.url,
          destination_url: e.pageUrl || e.url,
          destination_title: e.title || "",
          source: "chrome_extension",
          kind: "file",
          domain: e.domain || "",
          message: `Downloaded: ${e.fileName} from ${e.domain || e.url}`,
        },
      });
    } else {
      // File upload events
      events.push({
        type: "file",
        ts: Math.floor(e.ts / 1000),
        data: {
          action: "uploaded",
          path: e.fileName,
          file_name: e.fileName,
          file_size: e.fileSize,
          file_type: e.fileType,
          destination_url: e.pageUrl || e.url,
          destination_title: e.title || "",
          source: "chrome_extension",
          kind: e.kind || "file",
          folder_name: e.folderName || null,
        },
      });
    }
  }

  // Append site time summaries
  for (const [domain, info] of siteTimeMap) {
    if (info.seconds > 0) {
      events.push({
        type: "web_activity",
        ts: Math.floor(Date.now() / 1000),
        data: {
          url: info.url || "",
          domain,
          title: info.title || "",
          action: "active_time",
          duration_seconds: info.seconds,
          visits: info.visits,
          source: "chrome_extension",
          browser: "chrome",
          message: `Active ${info.seconds}s on ${domain}`,
        },
      });
    }
  }
  siteTimeMap.clear();

  if (events.length === 0) return;

  try {
    const resp = await fetch(config.ingestUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": config.apiKey,
      },
      body: JSON.stringify({
        device_id: config.deviceId,
        username: config.username || "unknown",
        events,
      }),
    });

    if (resp.ok) {
      stats.sent += queue.length;
      await chrome.storage.local.set({ [QUEUE]: [], [STATS]: stats });
    } else {
      stats.errors++;
      await chrome.storage.local.set({ [STATS]: stats });
      console.error("MoniSys flush failed:", resp.status);
    }
  } catch (err) {
    stats.errors++;
    await chrome.storage.local.set({ [STATS]: stats });
    console.error("MoniSys flush error:", err);
  }
}

// Handle messages from content scripts (file uploads)
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg.type) return;
  const url = msg.pageUrl || msg.url || sender.tab?.url || "";
  if (isDuplicate(msg.fileName, url)) return;
  queueEvent({
    fileName: msg.fileName,
    fileSize: msg.fileSize || 0,
    fileType: msg.fileType || "",
    kind: msg.kind || "file",
    folderName: msg.folderName || null,
    url,
    pageUrl: url,
    title: msg.title || sender.tab?.title || "",
    ts: msg.ts || Date.now(),
    method: msg.type,
  });
});

// Periodic flush
chrome.alarms.create(FLUSH_ALARM, { periodInMinutes: FLUSH_INTERVAL_MINUTES });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === FLUSH_ALARM) flushQueue();
});

// ── Download monitoring ──
chrome.downloads.onChanged.addListener(async (delta) => {
  // Only act when a download completes
  if (!delta.state || delta.state.current !== "complete") return;
  try {
    const items = await chrome.downloads.search({ id: delta.id });
    if (!items || items.length === 0) return;
    const item = items[0];
    // Skip extension-internal or empty downloads
    if (!item.filename) return;
    const fileName = item.filename.split(/[/\\]/).pop() || item.filename;
    const sourceUrl = item.finalUrl || item.url || "";
    const domain = extractDomain(sourceUrl);
    // Dedup with the same mechanism used for uploads
    if (isDuplicate(fileName, sourceUrl)) return;
    queueEvent({
      type: "file_download",
      ts: Date.now(),
      fileName,
      fileSize: item.fileSize || item.totalBytes || 0,
      fileType: item.mime || "",
      url: sourceUrl,
      pageUrl: item.referrer || sourceUrl,
      title: fileName,
      domain: domain || "",
      kind: "file",
    });
  } catch (_) { /* don't break on transient errors */ }
});

// Initialize on startup
chrome.runtime.onStartup.addListener(() => {
  flushQueue();
  // Set active tab
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]) {
      activeTabId = tabs[0].id;
      activeTabUrl = tabs[0].url || "";
      activeTabTitle = tabs[0].title || "";
      activeTabDomain = extractDomain(activeTabUrl) || "";
      activeTabStart = Date.now();
    }
  });
});
chrome.runtime.onInstalled.addListener(flushQueue);