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
const toast = $("#toast");
const sidebar = $("#sidebar");
const voiceButton = $("#voice-button");
const voiceButtonLabel = $("#voice-button-label");
const voiceStatus = $("#voice-status");
const SpeechRecognitionAPI = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
let voiceModeActive = false;
let recognitionRunning = false;
let isSpeaking = false;
let voiceRestartTimer = null;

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

function stopVoiceMode(showMessage = true) {
  voiceModeActive = false;
  clearTimeout(voiceRestartTimer);
  if (recognition && recognitionRunning) {
    try { recognition.stop(); } catch (_error) { /* Recognition may already be stopped. */ }
  }
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  recognitionRunning = false;
  isSpeaking = false;
  voiceButton.classList.remove("active");
  voiceButton.setAttribute("aria-pressed", "false");
  voiceButtonLabel.textContent = "Voice chat";
  voiceStatus.textContent = showMessage ? "Voice chat is off." : "Voice chat stopped.";
}

function startVoiceListening() {
  if (!voiceModeActive || !recognition || isSending || isSpeaking || recognitionRunning) return;
  clearTimeout(voiceRestartTimer);
  try {
    recognition.start();
  } catch (error) {
    if (error.name !== "InvalidStateError") {
      voiceStatus.textContent = "Microphone could not start. Check your browser permission.";
      showToast("Could not start the microphone. Check microphone permission.");
    }
  }
}

function speakText(text, resumeListening = false) {
  if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
    if (resumeListening && voiceModeActive) startVoiceListening();
    return;
  }

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  const containsUrduScript = /[\u0600-\u06FF]/u.test(text);
  const containsArabicScript = /[\u0600-\u06FF]/u.test(text);
  utterance.lang = containsUrduScript ? "ur-PK" : (navigator.language || "en-US");
  utterance.rate = 1;
  utterance.pitch = 1;

  const voices = window.speechSynthesis.getVoices();
  const preferredPrefix = containsArabicScript ? "ur" : (utterance.lang.split("-")[0] || "en");
  const preferredVoice = voices.find((voice) => voice.lang.toLowerCase().startsWith(preferredPrefix));
  if (preferredVoice) utterance.voice = preferredVoice;

  utterance.onstart = () => {
    isSpeaking = true;
    if (voiceModeActive) voiceStatus.textContent = "Nova AI is speaking…";
  };
  utterance.onend = () => {
    isSpeaking = false;
    if (resumeListening && voiceModeActive) {
      voiceStatus.textContent = "Listening… speak when you are ready.";
      voiceRestartTimer = setTimeout(startVoiceListening, 450);
    }
  };
  utterance.onerror = () => {
    isSpeaking = false;
    if (resumeListening && voiceModeActive) {
      voiceStatus.textContent = "Voice playback is unavailable. Listening again…";
      voiceRestartTimer = setTimeout(startVoiceListening, 700);
    }
  };

  window.speechSynthesis.speak(utterance);
}

function setupVoiceChat() {
  if (!SpeechRecognitionAPI || !("speechSynthesis" in window)) {
    voiceButton.disabled = true;
    voiceButton.title = "Voice chat is not supported by this browser.";
    voiceStatus.textContent = "Voice chat needs a browser with speech recognition and speech playback. Try the latest Google Chrome.";
    return;
  }

  recognition = new SpeechRecognitionAPI();
  recognition.continuous = false;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  recognition.lang = navigator.language || "en-US";

  recognition.onstart = () => {
    recognitionRunning = true;
    voiceStatus.textContent = "Listening… speak naturally. Nova will answer aloud.";
  };

  recognition.onresult = (event) => {
    const result = event.results && event.results[event.results.length - 1];
    const transcript = result && result[0] ? result[0].transcript.trim() : "";
    if (!transcript) return;

    input.value = transcript;
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 150) + "px";
    voiceStatus.textContent = "You said: " + transcript;
    sendMessage(transcript);
  };

  recognition.onerror = (event) => {
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      stopVoiceMode(false);
      voiceStatus.textContent = "Microphone access was blocked. Allow microphone permission in your browser and try again.";
      showToast("Please allow microphone access for Nova AI.");
    } else if (event.error === "audio-capture") {
      stopVoiceMode(false);
      voiceStatus.textContent = "No microphone was found. Connect a microphone and try again.";
      showToast("No microphone was found.");
    } else if (event.error !== "no-speech" && event.error !== "aborted") {
      voiceStatus.textContent = "Speech recognition had a problem. Try speaking again.";
    }
  };

  recognition.onend = () => {
    recognitionRunning = false;
    if (voiceModeActive && !isSending && !isSpeaking) {
      voiceRestartTimer = setTimeout(startVoiceListening, 500);
    }
  };

  voiceButton.addEventListener("click", () => {
    if (voiceModeActive) {
      stopVoiceMode();
      return;
    }
    voiceModeActive = true;
    voiceButton.classList.add("active");
    voiceButton.setAttribute("aria-pressed", "true");
    voiceButtonLabel.textContent = "Stop voice";
    voiceStatus.textContent = "Starting microphone… your browser may ask for permission.";
    startVoiceListening();
  });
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
  if (role === "assistant" && "speechSynthesis" in window) {
    const speakButton = document.createElement("button");
    speakButton.type = "button";
    speakButton.className = "message-speak";
    speakButton.textContent = "🔊 Listen";
    speakButton.setAttribute("aria-label", "Read this answer aloud");
    speakButton.addEventListener("click", () => speakText(text));
    body.append(speakButton);
  }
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
        message: message.trim()
      })
    });
    typingRow.remove();
    addMessage("assistant", result.answer);
    if (voiceModeActive) speakText(result.answer, true);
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
setupVoiceChat();
checkHealth();
loadHistory();
setInterval(checkHealth, 30000);