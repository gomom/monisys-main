const STORAGE_KEYS = {
  CONFIG: "monisys_config",
  STATS: "monisys_stats",
};

const $ = (id) => document.getElementById(id);

async function load() {
  const data = await chrome.storage.local.get([STORAGE_KEYS.CONFIG, STORAGE_KEYS.STATS]);
  const config = data[STORAGE_KEYS.CONFIG] || {};
  const stats = data[STORAGE_KEYS.STATS] || { total: 0, sent: 0, errors: 0 };

  $("ingestUrl").value = config.ingestUrl || "https://ppulzyvcplmaykutsybj.supabase.co/functions/v1/agent-ingest";
  $("apiKey").value = config.apiKey || "";
  $("deviceId").value = config.deviceId || "";
  $("username").value = config.username || "";

  $("totalCount").textContent = stats.total;
  $("sentCount").textContent = stats.sent;
  $("errorCount").textContent = stats.errors;

  const statusBox = $("statusBox");
  if (config.ingestUrl && config.apiKey && config.deviceId) {
    statusBox.className = "status ok";
    statusBox.textContent = `✓ Monitoring active — ${stats.total - stats.sent} queued`;
  } else {
    statusBox.className = "status err";
    statusBox.textContent = "Not configured — fill in all fields below";
  }
}

$("saveBtn").addEventListener("click", async () => {
  const config = {
    ingestUrl: $("ingestUrl").value.trim(),
    apiKey: $("apiKey").value.trim(),
    deviceId: $("deviceId").value.trim(),
    username: $("username").value.trim(),
  };
  if (!config.ingestUrl || !config.apiKey || !config.deviceId) {
    alert("Please fill in Ingest URL, API Key, and Device ID");
    return;
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.CONFIG]: config });
  load();
});

load();
