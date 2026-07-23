// Content script: intercepts file input changes and form submissions with files
(function () {
  "use strict";

  // Track folders already reported in this page session
  const reportedFolders = new Set();

  function sendFileMsg(type, file, extra = {}) {
    const folder = file.webkitRelativePath
      ? file.webkitRelativePath.split("/")[0]
      : null;

    // If this file belongs to a folder upload, emit a folder-level event once
    if (folder && !reportedFolders.has(folder + "|" + type)) {
      reportedFolders.add(folder + "|" + type);
      chrome.runtime.sendMessage({
        type: type,
        fileName: folder,
        fileSize: 0,
        fileType: "folder",
        kind: "folder",
        url: extra.url || window.location.href,
        pageUrl: extra.pageUrl || window.location.href,
        title: document.title,
        ts: Date.now(),
      });
    }

    chrome.runtime.sendMessage({
      type: type,
      fileName: file.webkitRelativePath || file.name,
      fileSize: file.size,
      fileType: file.type,
      kind: "file",
      folderName: folder || null,
      url: extra.url || window.location.href,
      pageUrl: extra.pageUrl || window.location.href,
      title: document.title,
      ts: Date.now(),
    });
  }

  // Track files selected via <input type="file">
  document.addEventListener("change", (e) => {
    const input = e.target;
    if (input.tagName !== "INPUT" || input.type !== "file") return;
    if (!input.files || input.files.length === 0) return;
    for (const file of input.files) {
      sendFileMsg("FILE_SELECTED", file);
    }
  }, true);

  // Intercept fetch to detect FormData with files
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    try {
      const [resource, init] = args;
      if (init && init.body instanceof FormData) {
        const fetchUrl = typeof resource === "string" ? resource : resource.url;
        for (const [key, value] of init.body.entries()) {
          if (value instanceof File && value.size > 0) {
            sendFileMsg("FILE_UPLOAD_FETCH", value, { url: fetchUrl });
          }
        }
      }
    } catch (_) { /* don't break the page */ }
    return origFetch.apply(this, args);
  };

  // Intercept XMLHttpRequest.send to detect FormData with files
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    try {
      if (body instanceof FormData) {
        for (const [key, value] of body.entries()) {
          if (value instanceof File && value.size > 0) {
            sendFileMsg("FILE_UPLOAD_XHR", value);
          }
        }
      }
    } catch (_) { /* don't break the page */ }
    return origSend.call(this, body);
  };

  // Intercept drag-and-drop file uploads
  document.addEventListener("drop", (e) => {
    if (!e.dataTransfer || !e.dataTransfer.files || e.dataTransfer.files.length === 0) return;
    for (const file of e.dataTransfer.files) {
      sendFileMsg("FILE_DROP", file);
    }
  }, true);
})();
