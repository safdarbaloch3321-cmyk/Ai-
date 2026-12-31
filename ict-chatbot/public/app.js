"use strict";

const $ = (selector) => document.querySelector(selector);
const welcomePanel = $("#welcome-panel");
const messagesPanel = $("#messages");
const messageScroll = $("#message-scroll");
const input = $("#message-input");
const form = $("#chat-form");
const sendButton = $("#send-button");
const historyList = $("#history-list");
const aiStatus = $("#ai-status");
const dbStatus = $("#db-status");
const languageSelect = $("#language-select");
const toast = $("#toast");
const sidebar = $("#sidebar");

function makeId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = Math.random() * 16 | 0;
    return (char === "x" ? random : (random & 3 | 8)).toString(16);
  });
}

let clientKey = localStorage.getItem("novaClientKey");
if (!clientKey) {
  clientKey = makeId();
  localStorage.setItem("novaClientKey", clientKey);
}
let activeConversation = null;
let isSending = false;
let toastTimer = null;

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3200);
}

function setStatus(element, text, state) {
  element.className = "status-chip " + state;
  const dot = document.createElement("span");
  dot.className = "status-dot";
  element.replaceChildren(dot, document.createTextNode(text));
}

async function request(url, options) {
  const response = await fetch(url, options || {});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data;
}

async function checkHealth() {
  try {
    const health = await request("/api/health");
    setStatus(aiStatus, health.aiConfigured ? "AI ready" : "AI setup needed", health.aiConfigured ? "ok" : "warn");
    setStatus(dbStatus, health.database === "connected" ? "MongoDB connected" : "Database offline", health.database === "connected" ? "ok" : "bad");
  } catch (_error) {
    setStatus(aiStatus, "Server unavailable", "bad");
    setStatus(dbStatus, "Database unknown", "warn");
  }
}

function showWelcome() {
  welcomePanel.hidden = false;
  messagesPanel.replaceChildren();
  messageScroll.scrollTop = 0;
}

function addMessage(role, text) {
  welcomePanel.hidden = true;
  const row = document.createElement("div");
  row.className = "message-row " + (role === "user" ? "user" : "assistant");

  const avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.textContent = role === "user" ? "◉" : "✦";

  const body = document.createElement("div");
  body.className = "message-body";

  const meta = document.createElement("div");
  meta.className = "message-meta";
  meta.textContent = role === "user" ? "YOU" : "NOVA AI";

  const bubble = document.createElement("div");
  bubble.className = "message-bubble";
  bubble.textContent = text;

  body.append(meta, bubble);
  row.append(avatar, body);
  messagesPanel.append(row);
  messageScroll.scrollTop = messageScroll.scrollHeight;
  return row;
}

function addTyping() {
  const row = addMessage("assistant", "Nova is thinking");
  row.classList.add("typing");
  const bubble = row.querySelector(".message-bubble");
  const dots = document.createElement("span");
  dots.className = "typing-dots";
  for (let index = 0; index < 3; index += 1) dots.append(document.createElement("i"));
  bubble.append(dots);
  return row;
}

async function loadHistory() {
  try {
    const result = await request("/api/conversations?clientKey=" + encodeURIComponent(clientKey));
    historyList.replaceChildren();
    if (!result.conversations.length) {
      const empty = document.createElement("div");
      empty.className = "history-empty";
      empty.textContent = "Your chats will appear here.";
      historyList.append(empty);
      return;
    }

    for (const conversation of result.conversations) {
      const row = document.createElement("div");
      row.className = "history-row";

      const open = document.createElement("button");
      open.type = "button";
      open.className = "history-open" + (activeConversation === conversation.conversationId ? " active" : "");
      open.textContent = conversation.title || "New conversation";
      open.title = conversation.title || "New conversation";
      open.addEventListener("click", () => openConversation(conversation.conversationId));

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "history-delete";
      remove.textContent = "×";
      remove.setAttribute("aria-label", "Delete conversation");
      remove.title = "Delete this conversation";
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        deleteConversation(conversation.conversationId);
      });

      row.append(open, remove);
      historyList.append(row);
    }
  } catch (_error) {
    historyList.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "history-empty";
    empty.textContent = "Chat history will appear when MongoDB is connected.";
    historyList.append(empty);
  }
}

async function openConversation(conversationId) {
  try {
    const data = await request(
      "/api/conversations/" + encodeURIComponent(conversationId) +
      "?clientKey=" + encodeURIComponent(clientKey)
    );
    activeConversation = data.conversationId;
    messagesPanel.replaceChildren();
    welcomePanel.hidden = true;
    for (const message of data.messages || []) addMessage(message.role, message.text);
    if (!data.messages || !data.messages.length) showWelcome();
    await loadHistory();
    sidebar.classList.remove("open");
  } catch (error) {
    showToast(error.message);
  }
}

async function deleteConversation(conversationId) {
  if (!window.confirm("Delete this conversation and its saved chat history?")) return;
  try {
    await request(
      "/api/conversations/" + encodeURIComponent(conversationId) +
      "?clientKey=" + encodeURIComponent(clientKey),
      { method: "DELETE" }
    );
    if (activeConversation === conversationId) {
      activeConversation = null;
      showWelcome();
    }
    await loadHistory();
    showToast("Conversation deleted.");
  } catch (error) {
    showToast(error.message);
  }
}

function startNewConversation() {
  activeConversation = makeId();
  showWelcome();
  input.value = "";
  input.focus();
  loadHistory();
  sidebar.classList.remove("open");
}

async function sendMessage(message) {
  if (isSending || !message.trim()) return;
  if (!activeConversation) activeConversation = makeId();

  const conversationId = activeConversation;
  addMessage("user", message.trim());
  input.value = "";
  input.style.height = "auto";
  isSending = true;
  sendButton.disabled = true;
  const typingRow = addTyping();

  try {
    const result = await request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        clientKey,
        conversationId,
        message: message.trim(),
        replyLanguage: languageSelect.value
      })
    });
    typingRow.remove();
    addMessage("assistant", result.answer);
    await loadHistory();
  } catch (error) {
    typingRow.remove();
    addMessage("assistant", "I couldn't complete that request.\n\n" + error.message);
    if (error.message.includes("GEMINI_API_KEY")) setStatus(aiStatus, "AI setup needed", "warn");
    if (error.message.toLowerCase().includes("database")) setStatus(dbStatus, "Database offline", "bad");
  } finally {
    isSending = false;
    sendButton.disabled = false;
    input.focus();
    messageScroll.scrollTop = messageScroll.scrollHeight;
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  sendMessage(input.value);
});
input.addEventListener("input", () => {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 150) + "px";
});
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    form.requestSubmit();
  }
});
$("#new-chat").addEventListener("click", startNewConversation);
$("#mobile-menu").addEventListener("click", () => sidebar.classList.toggle("open"));
document.querySelectorAll("[data-prompt]").forEach((button) => {
  button.addEventListener("click", () => {
    input.value = button.getAttribute("data-prompt") || "";
    input.focus();
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 150) + "px";
    form.requestSubmit();
  });
});

showWelcome();
checkHealth();
loadHistory();
setInterval(checkHealth, 30000);