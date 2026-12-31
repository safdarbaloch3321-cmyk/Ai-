"use strict";

const path = require("node:path");
const express = require("express");
const mongoose = require("mongoose");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const MODEL = process.env.GEMINI_MODEL || "gemini-3.8-flash";
const MONGODB_URI = process.env.MONGODB_URI || "";

app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"],
    imgSrc: ["'self'", "data:"], connectSrc: ["'self'"], fontSrc: ["'self'", "data:"],
    objectSrc: ["'none'"], frameAncestors: ["'none'"]
  }},
  referrerPolicy: { policy: "strict-origin-when-cross-origin" }
}));
app.use(express.json({ limit: "24kb" }));
app.use("/api", rateLimit({
  windowMs: 60000, limit: 35, standardHeaders: "draft-8", legacyHeaders: false,
  message: { error: "Too many requests. Please pause for a moment and try again." }
}));

const messageSchema = new mongoose.Schema({
  role: { type: String, enum: ["user", "assistant"], required: true },
  text: { type: String, required: true, maxlength: 9000 },
  createdAt: { type: Date, default: Date.now }
}, { _id: false });

const conversationSchema = new mongoose.Schema({
  clientKey: { type: String, required: true, index: true },
  conversationId: { type: String, required: true },
  title: { type: String, required: true, maxlength: 70 },
  messages: { type: [messageSchema], default: [] }
}, { timestamps: true });

conversationSchema.index({ clientKey: 1, conversationId: 1 }, { unique: true });
const Conversation = mongoose.model("Conversation", conversationSchema);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validId = (value) => typeof value === "string" && uuidPattern.test(value);
const dbReady = () => mongoose.connection.readyState === 1;

async function connectMongo() {
  if (!MONGODB_URI || dbReady() || mongoose.connection.readyState === 2) return;
  try {
    await mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 10000, maxPoolSize: 10 });
    await Conversation.init();
    console.log("MongoDB connected; conversation index is ready.");
  } catch (error) {
    console.error("MongoDB connection failed:", error.message);
    const retry = setTimeout(connectMongo, 12000);
    retry.unref();
  }
}
mongoose.connection.on("disconnected", () => {
  console.warn("MongoDB connection interrupted.");
  const retry = setTimeout(connectMongo, 5000);
  retry.unref();
});
if (MONGODB_URI) connectMongo();
else console.warn("MONGODB_URI is not configured.");

app.get("/api/health", (_req, res) => res.json({
  ok: true,
  aiConfigured: Boolean(process.env.GEMINI_API_KEY),
  database: dbReady() ? "connected" : "disconnected",
  model: MODEL
}));

function requireDatabase(_req, res, next) {
  if (!dbReady()) return res.status(503).json({
    error: "The chat database is connecting. Please try again in a few seconds."
  });
  next();
}

app.get("/api/conversations", requireDatabase, async (req, res, next) => {
  try {
    const clientKey = req.query.clientKey;
    if (!validId(clientKey)) return res.status(400).json({ error: "A valid browser session is required." });
    const conversations = await Conversation.find({ clientKey })
      .sort({ updatedAt: -1 }).limit(35)
      .select("conversationId title updatedAt").lean();
    res.json({ conversations });
  } catch (error) { next(error); }
});

app.get("/api/conversations/:conversationId", requireDatabase, async (req, res, next) => {
  try {
    const clientKey = req.query.clientKey;
    const conversationId = req.params.conversationId;
    if (!validId(clientKey) || !validId(conversationId)) {
      return res.status(400).json({ error: "Invalid conversation request." });
    }
    const conversation = await Conversation.findOne({ clientKey, conversationId }).lean();
    if (!conversation) return res.status(404).json({ error: "Conversation not found." });
    res.json({
      conversationId: conversation.conversationId,
      title: conversation.title,
      messages: conversation.messages
    });
  } catch (error) { next(error); }
});

app.delete("/api/conversations/:conversationId", requireDatabase, async (req, res, next) => {
  try {
    const clientKey = req.query.clientKey;
    const conversationId = req.params.conversationId;
    if (!validId(clientKey) || !validId(conversationId)) {
      return res.status(400).json({ error: "Invalid conversation request." });
    }
    await Conversation.deleteOne({ clientKey, conversationId });
    res.json({ ok: true });
  } catch (error) { next(error); }
});

const systemInstruction = [
  "You are Nova AI, a clear and thoughtful multilingual general-purpose assistant for an educational ICT project.",
  "Understand and respond naturally in Urdu script, Roman Urdu and English.",
  "When the user writes Urdu script, answer in Urdu script. When the user writes Roman Urdu, answer in Roman Urdu. When the user writes English, answer in English. For mixed-language messages, follow the dominant language and style.",
  "If the user explicitly selects a reply language, use it while preserving names, technical terms and code accurately.",
  "Give useful, well-structured explanations. For learning questions, explain concepts step by step with examples suited to the learner's level.",
  "Be honest about uncertainty. Never invent sources, statistics or current events, and never claim to have browsed the live internet. Your built-in knowledge may not include recent developments.",
  "Do not claim to perform actions outside this chat. Protect private information and never request passwords, API keys or other secrets.",
  "Follow safety requirements. Do not provide instructions that enable harm, dangerous activity or wrongdoing. For high-stakes topics, provide cautious general information."
].join(" ");

function languageInstruction(language) {
  const choices = {
    auto: "Detect the user's language and mirror it.",
    ur: "Reply in Urdu script.",
    roman: "Reply in Roman Urdu.",
    en: "Reply in English."
  };
  return choices[language] || choices.auto;
}

app.post("/api/chat", requireDatabase, async (req, res, next) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(503).json({
        error: "AI setup is not finished. Add GEMINI_API_KEY to this Railway service to enable replies."
      });
    }

    const body = req.body || {};
    const clientKey = body.clientKey;
    const conversationId = body.conversationId;
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const replyLanguage = typeof body.replyLanguage === "string" ? body.replyLanguage : "auto";

    if (!validId(clientKey) || !validId(conversationId)) {
      return res.status(400).json({ error: "Please refresh the page and start a new chat." });
    }
    if (!message || message.length > 5000) {
      return res.status(400).json({ error: "Please enter a message between 1 and 5,000 characters." });
    }

    let conversation = await Conversation.findOne({ clientKey, conversationId });
    if (!conversation) {
      conversation = new Conversation({
        clientKey, conversationId,
        title: message.replace(/\s+/g, " ").slice(0, 58),
        messages: []
      });
    }

    const contents = conversation.messages.slice(-14).map((item) => ({
      role: item.role === "assistant" ? "model" : "user",
      parts: [{ text: item.text }]
    }));
    contents.push({ role: "user", parts: [{ text: message }] });

    const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(MODEL) + ":generateContent";
    const upstream = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": process.env.GEMINI_API_KEY
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemInstruction + " " + languageInstruction(replyLanguage) }]
        },
        contents,
        generationConfig: { temperature: 0.7, maxOutputTokens: 1800 }
      }),
      signal: AbortSignal.timeout(50000)
    });

    if (!upstream.ok) {
      console.error("Gemini request failed with HTTP status:", upstream.status);
      return res.status(upstream.status === 429 ? 429 : 502).json({
        error: upstream.status === 429
          ? "The AI service is receiving too many requests. Please try again shortly."
          : "The AI service could not complete this request. Check the API key and model settings."
      });
    }

    const payload = await upstream.json();
    const answer = (payload.candidates?.[0]?.content?.parts || [])
      .map((part) => typeof part.text === "string" ? part.text : "")
      .join("").trim();
    if (!answer) return res.status(502).json({ error: "The AI service returned an empty reply. Please try again." });

    conversation.messages.push(
      { role: "user", text: message, createdAt: new Date() },
      { role: "assistant", text: answer, createdAt: new Date() }
    );
    if (conversation.messages.length > 60) conversation.messages = conversation.messages.slice(-60);
    await conversation.save();

    res.json({ answer, conversationId, title: conversation.title });
  } catch (error) {
    if (error.name === "AbortError" || error.name === "TimeoutError") {
      return res.status(504).json({ error: "The AI response took too long. Please try again." });
    }
    next(error);
  }
});

app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"], maxAge: "1h" }));
app.use((error, _req, res, _next) => {
  console.error("Request failed:", error.message);
  if (res.headersSent) return;
  res.status(500).json({ error: "Something went wrong on the server. Please try again." });
});

app.listen(PORT, "0.0.0.0", () => console.log("Nova AI server listening on port " + PORT));