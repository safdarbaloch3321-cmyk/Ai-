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
const dashAi = $("#dash-ai"), dashDb = $("#dash-db"), dashAiNote = $("#dash-ai-note"), dashDbNote = $("#dash-db-note"), dashVoice = $("#dash-voice");
const toast = $("#toast");
const sidebar = $("#sidebar");
const voiceButton = $("#voice-button");
const voiceButtonLabel = $("#voice-button-label");
const voiceSendButton = $("#voice-send-button");
const voiceStatus = $("#voice-status");
let voiceModeActive = false;
let voiceStream = null;
let voiceRecorder = null;
let voiceChunks = [];
let voiceRecordingTimer = null;
let discardVoiceRecording = false;
let isSpeaking = false;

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

function stopVoiceMode() {
  voiceModeActive = false;
  clearTimeout(voiceRecordingTimer);

  if (voiceRecorder && voiceRecorder.state !== "inactive") {
    discardVoiceRecording = true;
    try { voiceRecorder.stop(); } catch (_error) { /* Recorder may already be stopping. */ }
  }

  if (voiceStream) {
    voiceStream.getTracks().forEach((track) => track.stop());
    voiceStream = null;
  }

  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  isSpeaking = false;
  voiceButton.classList.remove("active");
  voiceButton.setAttribute("aria-pressed", "false");
  voiceButtonLabel.textContent = "Talk to Baloch AI";
  voiceSendButton.hidden = true;
  voiceStatus.textContent = "Voice chat is off.";
  if (dashVoice) dashVoice.textContent = "Stopped";
}

function audioBlobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("The voice recording could not be read."));
    reader.onloadend = () => {
      const dataUrl = String(reader.result || "");
      const comma = dataUrl.indexOf(",");
      if (comma < 0) return reject(new Error("The voice recording format was invalid."));
      resolve(dataUrl.slice(comma + 1));
    };
    reader.readAsDataURL(blob);
  });
}

function normalizeAudioMimeType(mimeType) {
  const value = (mimeType || "").toLowerCase();
  if (value.includes("webm")) return "audio/webm";
  if (value.includes("ogg")) return "audio/ogg";
  if (value.includes("mp4") || value.includes("m4a")) return "audio/mp4";
  if (value.includes("mpeg") || value.includes("mp3")) return "audio/mpeg";
  if (value.includes("wav")) return "audio/wav";
  if (value.includes("aac")) return "audio/aac";
  if (value.includes("opus")) return "audio/opus";
  return "audio/webm";
}

function startVoiceRecording() {
  if (!voiceModeActive || !voiceStream || isSending || isSpeaking || voiceRecorder) return;

  try {
    const mimeOptions = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/ogg;codecs=opus",
      "audio/mp4"
    ];
    const mimeType = mimeOptions.find((type) => MediaRecorder.isTypeSupported(type));
    voiceRecorder = mimeType
      ? new MediaRecorder(voiceStream, { mimeType })
      : new MediaRecorder(voiceStream);
    voiceChunks = [];
    discardVoiceRecording = false;

    voiceRecorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) voiceChunks.push(event.data);
    };

    voiceRecorder.onerror = () => {
      voiceStatus.textContent = "The microphone recording stopped unexpectedly.";
      showToast("Microphone recording failed. Please try again.");
    };

    voiceRecorder.onstop = async () => {
      const completedRecorder = voiceRecorder;
      voiceRecorder = null;
      voiceSendButton.hidden = true;

      if (discardVoiceRecording || !voiceModeActive) {
        voiceChunks = [];
        return;
      }

      const blob = new Blob(voiceChunks, { type: completedRecorder?.mimeType || "audio/webm" });
      voiceChunks = [];
      if (blob.size < 1000) {
        voiceStatus.textContent = "No clear speech was recorded. Listening again…";
        setTimeout(startVoiceRecording, 700);
        return;
      }
      if (blob.size > 3500000) {
        voiceStatus.textContent = "That recording was too long. Please send a shorter voice message.";
        showToast("Please keep each voice message under 15 seconds.");
        setTimeout(startVoiceRecording, 1000);
        return;
      }

      try {
        voiceStatus.textContent = "Baloch AI is understanding your voice message…";
        const audioBase64 = await audioBlobToBase64(blob);
        await sendMessage("", {
          audioBase64,
          audioMimeType: normalizeAudioMimeType(blob.type)
        });
      } catch (error) {
        voiceStatus.textContent = error.message;
        showToast(error.message);
        if (voiceModeActive) setTimeout(startVoiceRecording, 1000);
      }
    };

    voiceRecorder.start();
    voiceSendButton.hidden = false;
    voiceStatus.textContent = "Recording… speak naturally, then tap Send voice. Max 15 seconds.";
    voiceRecordingTimer = setTimeout(() => {
      if (voiceRecorder && voiceRecorder.state === "recording") {
        voiceStatus.textContent = "15-second voice recording limit reached. Sending…";
        stopVoiceRecording(true);
      }
    }, 15000);
  } catch (error) {
    voiceStatus.textContent = "The microphone could not start. Check your microphone permission.";
    showToast("Could not start microphone recording: " + error.message);
    stopVoiceMode();
  }
}

function stopVoiceRecording(sendRecording) {
  clearTimeout(voiceRecordingTimer);
  if (!voiceRecorder || voiceRecorder.state === "inactive") return;
  discardVoiceRecording = !sendRecording;
  try {
    voiceRecorder.stop();
  } catch (_error) {
    voiceRecorder = null;
    voiceSendButton.hidden = true;
  }
}

function speakText(text) {
  if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
    if (voiceModeActive) {
      voiceStatus.textContent = "Text-to-speech is unavailable in this browser. Voice session stopped.";
      stopVoiceMode();
    }
    return;
  }

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  const containsUrduScript = /[\u0600-\u06FF]/u.test(text);
  utterance.lang = containsUrduScript ? "ur-PK" : (navigator.language || "en-US");
  utterance.rate = 1;
  utterance.pitch = 1;

  const voices = window.speechSynthesis.getVoices();
  const preferredPrefix = containsUrduScript ? "ur" : (utterance.lang.split("-")[0] || "en");
  const preferredVoice = voices.find((voice) => voice.lang.toLowerCase().startsWith(preferredPrefix));
  if (preferredVoice) utterance.voice = preferredVoice;

  isSpeaking = true;
  utterance.onstart = () => {
    if (voiceModeActive) voiceStatus.textContent = "Baloch AI is speaking…";
  };
  utterance.onend = () => {
    isSpeaking = false;
    if (voiceModeActive) {
      stopVoiceMode();
      voiceStatus.textContent = "Reply finished. Tap Talk to Baloch AI when you want to speak again.";
    }
  };
  utterance.onerror = () => {
    isSpeaking = false;
    if (voiceModeActive) {
      stopVoiceMode();
      voiceStatus.textContent = "Voice playback ended. Tap Talk to Baloch AI to start again.";
    }
  };

  window.speechSynthesis.speak(utterance);
}

async function startVoiceMode() {
  if (voiceModeActive) {
    stopVoiceMode();
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined" ||
      !("speechSynthesis" in window)) {
    voiceButton.disabled = true;
    voiceStatus.textContent = "Voice chat needs a modern browser with microphone recording and spoken playback. Try the latest Google Chrome.";
    return;
  }

  try {
    voiceStatus.textContent = "Allow microphone access in the browser prompt…";
    voiceStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });
    voiceModeActive = true;
    voiceButton.classList.add("active");
    voiceButton.setAttribute("aria-pressed", "true");
    voiceButtonLabel.textContent = "Stop listening";
    voiceStatus.textContent = "Voice chat is on.";
    if (dashVoice) dashVoice.textContent = "Active";
    startVoiceRecording();
  } catch (error) {
    voiceStream = null;
    voiceStatus.textContent = "Microphone access was blocked or unavailable. Allow microphone permission and try again.";
    showToast("Baloch AI needs microphone permission for voice chat.");
  }
}

function setupVoiceChat() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined" ||
      !("speechSynthesis" in window)) {
    voiceButton.disabled = true;
    voiceButton.title = "Voice chat is not supported by this browser.";
    voiceStatus.textContent = "Voice chat needs a modern browser with microphone recording and spoken playback. Try the latest Google Chrome.";
    return;
  }

  voiceButton.addEventListener("click", startVoiceMode);
  voiceSendButton.addEventListener("click", () => stopVoiceRecording(true));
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
    if (dashAi) { dashAi.textContent = health.aiConfigured ? "Online" : "Setup needed"; dashAiNote.textContent = health.aiConfigured ? "AI provider is configured" : "API key needs configuration"; }
    if (dashDb) { dashDb.textContent = health.database === "connected" ? "Connected" : "Offline"; dashDbNote.textContent = health.database === "connected" ? "Conversation storage is ready" : "Saved chats may be unavailable"; }
  } catch (_error) {
    setStatus(aiStatus, "Server unavailable", "bad");
    setStatus(dbStatus, "Database unknown", "warn");
    if (dashAi) { dashAi.textContent = "Unavailable"; dashAiNote.textContent = "Could not check app server"; }
    if (dashDb) { dashDb.textContent = "Unknown"; dashDbNote.textContent = "Could not check database"; }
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
  meta.textContent = role === "user" ? "YOU" : "BALOCH AI";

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
  const row = addMessage("assistant", "Baloch AI is thinking");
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
  if (typeof showPage === "function") showPage("chat");
  activeConversation = makeId();
  showWelcome();
  input.value = "";
  input.focus();
  loadHistory();
  sidebar.classList.remove("open");
}

async function sendMessage(message, audioPayload = null) {
  if (isSending || (!message.trim() && !audioPayload)) return;
  if (!activeConversation) activeConversation = makeId();

  const conversationId = activeConversation;
  const displayMessage = audioPayload ? "🎙 Voice message" : message.trim();
  const userRow = addMessage("user", displayMessage);
  input.value = "";
  input.style.height = "auto";
  isSending = true;
  sendButton.disabled = true;
  voiceSendButton.disabled = true;
  const typingRow = addTyping();

  try {
    const requestBody = {
      clientKey,
      conversationId,
      message: audioPayload ? "" : message.trim()
    };
    if (audioPayload) Object.assign(requestBody, audioPayload);

    const result = await request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody)
    });

    typingRow.remove();
    if (audioPayload && result.transcript) {
      const userBubble = userRow.querySelector(".message-bubble");
      if (userBubble) userBubble.textContent = result.transcript;
    }
    if (audioPayload && result.transcript) {
      const spoken = result.transcript.toLowerCase().trim().replace(/[.!?،۔]+$/g, "");
      const stopWords = /^(stop|stop listening|turn off|band karo|band kar do|bas|ruk jao|رک جاؤ|بند کرو|بند کر دو|خاموش ہو جاؤ)$/i;
      const startWords = /^(start|start listening|resume|shuru|shuru karo|dobara shuru|چالو کرو|شروع کرو|دوبارہ شروع کرو)$/i;
      if (stopWords.test(spoken)) {
        const bubble = userRow.querySelector(".message-bubble"); if (bubble) bubble.textContent = result.transcript;
        addMessage("assistant", "Voice mode stopped. You can start it again whenever you are ready.");
        stopVoiceMode(); await loadHistory(); return;
      }
      if (startWords.test(spoken)) {
        const bubble = userRow.querySelector(".message-bubble"); if (bubble) bubble.textContent = result.transcript;
        addMessage("assistant", "Voice mode is on. Go ahead and speak.");
        voiceStatus.textContent = "Listening again…"; await loadHistory(); return;
      }
    }
    addMessage("assistant", result.answer);
    if (voiceModeActive) speakText(result.answer);
    await loadHistory();
  } catch (error) {
    typingRow.remove();
    addMessage("assistant", "I couldn't complete that request.\n__NL__" + error.message);
    if (error.message.includes("GEMINI_API_KEY")) setStatus(aiStatus, "AI setup needed", "warn");
    if (error.message.toLowerCase().includes("database")) setStatus(dbStatus, "Database offline", "bad");
    if (voiceModeActive) voiceStatus.textContent = error.message;
  } finally {
    isSending = false;
    sendButton.disabled = false;
    voiceSendButton.disabled = false;
    input.focus();
    messageScroll.scrollTop = messageScroll.scrollHeight;
    // Voice replies are one-shot: do not automatically reopen the microphone here.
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
const pageTitles = { overview: "Overview", dashboard: "Dashboard", chat: "New chat", images: "Images", library: "Library", plugins: "Plugins", more: "More" };
function showPage(name) {
  const page = pageTitles[name] ? name : "chat";
  document.querySelectorAll(".page-view").forEach(v => v.classList.toggle("active", v.id === "page-" + page));
  document.querySelectorAll(".nav-item").forEach(b => b.classList.toggle("active", b.dataset.page === page));
  const title = document.querySelector("#page-title");
  if (title) title.innerHTML = pageTitles[page] + ' <span class="online-mark"></span>';
  sidebar.classList.remove("open");
  if (page === "chat") setTimeout(() => input.focus(), 80);
  if (page === "library") renderLibrary();
}
document.querySelectorAll("[data-page]").forEach(b => b.addEventListener("click", () => showPage(b.dataset.page)));
document.querySelectorAll("[data-go]").forEach(b => b.addEventListener("click", () => showPage(b.dataset.go)));
document.querySelector(".brand")?.addEventListener("click", () => showPage("overview"));

const LIBRARY_KEY = "balochAiLibrary";
function readLibrary() {
  try { const value = JSON.parse(localStorage.getItem(LIBRARY_KEY) || "[]"); return Array.isArray(value) ? value : []; }
  catch (_error) { return []; }
}
function renderLibrary() {
  const items = $("#library-items"), count = $("#library-count");
  if (!items || !count) return;
  const saved = readLibrary();
  count.textContent = saved.length + (saved.length === 1 ? " saved item" : " saved items");
  items.replaceChildren();
  if (!saved.length) {
    const empty = document.createElement("div"); empty.className = "library-empty";
    empty.textContent = "Your library is empty. Save a prompt from the Images workspace to begin.";
    items.append(empty); return;
  }
  saved.forEach((item, index) => {
    const card = document.createElement("article"); card.className = "library-item";
    const title = document.createElement("strong"); title.textContent = item.title || "Saved image prompt";
    const content = document.createElement("p"); content.textContent = item.text;
    const actions = document.createElement("div"); actions.className = "library-item-actions";
    const use = document.createElement("button"); use.type = "button"; use.className = "secondary-action"; use.textContent = "Use prompt";
    use.addEventListener("click", () => { $("#image-prompt").value = item.text; showPage("images"); });
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "secondary-action"; remove.textContent = "Remove";
    remove.addEventListener("click", () => { const next = readLibrary(); next.splice(index, 1); localStorage.setItem(LIBRARY_KEY, JSON.stringify(next)); renderLibrary(); });
    actions.append(use, remove); card.append(title, content, actions); items.append(card);
  });
}
$("#save-image-prompt")?.addEventListener("click", () => {
  const value = $("#image-prompt").value.trim();
  if (!value) return showToast("Write an image idea first.");
  const saved = readLibrary(); saved.unshift({ title: value.slice(0, 48), text: value, savedAt: Date.now() });
  localStorage.setItem(LIBRARY_KEY, JSON.stringify(saved)); showToast("Prompt saved to your Library.");
});
$("#improve-image-prompt")?.addEventListener("click", () => {
  const value = $("#image-prompt").value.trim();
  if (!value) return showToast("Write an image idea first.");
  showPage("chat"); input.value = "Improve this image-generation prompt with a clear subject, visual style, composition, lighting and aspect ratio:\n\n" + value; form.requestSubmit();
});
$("#refresh-library")?.addEventListener("click", renderLibrary);
renderLibrary();

/* Opening splash: enter the existing workspace or jump to a section. */
const launchScreen = document.getElementById("launch-screen");
function enterBalochAI(page = "chat") {
  if (!launchScreen) return;
  launchScreen.classList.add("leaving");
  window.setTimeout(() => { launchScreen.hidden = true; showPage(page); }, 430);
}
document.getElementById("launch-start")?.addEventListener("click", () => enterBalochAI("chat"));
document.querySelectorAll("[data-splash-page]").forEach(button => {
  button.addEventListener("click", () => enterBalochAI(button.dataset.splashPage));
});

/* Let the mascot notice the pointer and gently turn its head/eyes. */
(() => {
  const mascot = document.getElementById("launch-mascot");
  const robot = mascot?.querySelector(".launch-robot");
  const pupils = mascot?.querySelectorAll(".robot-pupil");
  if (!mascot || !robot) return;
  let frame = 0, tx = 0, ty = 0;
  const move = event => {
    const rect = mascot.getBoundingClientRect();
    const x = (event.clientX - (rect.left + rect.width / 2)) / Math.max(1, rect.width / 2);
    const y = (event.clientY - (rect.top + rect.height / 2)) / Math.max(1, rect.height / 2);
    tx = Math.max(-1, Math.min(1, x)); ty = Math.max(-1, Math.min(1, y));
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      robot.style.transform = `rotateY(${tx * 13}deg) rotateX(${-ty * 8}deg) translate3d(${tx * 5}px,${ty * 3}px,12px)`;
      pupils?.forEach(pupil => {
        const baseX = pupil.dataset.pupil === "left" ? 148 : 218;
        pupil.setAttribute("cx", String(baseX + tx * 5));
        pupil.setAttribute("cy", String(151 + ty * 4));
      });
    });
  };
  const reset = () => {
    tx = 0; ty = 0;
    robot.style.transform = "";
    pupils?.forEach(pupil => {
      pupil.setAttribute("cx", pupil.dataset.pupil === "left" ? "148" : "218");
      pupil.setAttribute("cy", "151");
    });
  };
  window.addEventListener("pointermove", move, {passive:true});
  mascot.addEventListener("pointerleave", reset);
  window.addEventListener("blur", reset);
})();
