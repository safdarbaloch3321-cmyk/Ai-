"use strict";

const path = require("node:path");
const express = require("express");
const mongoose = require("mongoose");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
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
app.use(express.json({ limit: "8mb" }));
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
  "You are Baloch AI, a clear and thoughtful multilingual general-purpose assistant for an educational ICT project.",
  "You were created and built by Safdar Baloch. If asked who created, made, built or developed you, clearly say that Safdar Baloch created you. Answer this in the language and writing script of the latest user message. Do not attribute your creation to another person or company.",
  "Understand and respond naturally in Urdu script, Roman Urdu and English.",
  "Automatically detect the language and writing script of EACH latest user message. Never ask the user to select a language.",
  "If the latest message is written in Urdu script, reply naturally in Urdu script. If it is Roman Urdu written with the Latin alphabet, reply in Roman Urdu with the Latin alphabet. If it is English, reply in English. For mixed-language messages, use the dominant language and its script. For other languages, respond in that same language whenever possible.",
  "Decide the reply language again for every new message. The latest user message takes priority over the previous conversation language; do not keep replying in an older language when the user switches.",
  "Give useful, well-structured explanations. For learning questions, explain concepts step by step with examples suited to the learner's level.",
  "Use the built-in Google Search tool whenever a question needs current or changing information, including today’s news, weather, events, public facts, technology updates, prices, schedules, and recent developments. For stable general knowledge, answer directly. Never pretend you searched if no search results were returned. Clearly distinguish confirmed facts from uncertainty.",
  "Do not claim to perform actions outside this chat. Protect private information and never request passwords, API keys or other secrets.",
  "Follow safety requirements. Do not provide instructions that enable harm, dangerous activity or wrongdoing. For high-stakes topics, provide cautious general information."
].join(" ");


function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateGeminiAnswer(contents, audioMode = false) {
  // Keep a small fallback ladder: model capacity limits can differ by model.
  const models = [...new Set([
    MODEL,
    "gemini-3.8-flash",
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite"
  ])];
  let lastStatus = null;
  let lastMessage = "";

  for (const model of models) {
    // Google Search grounding can have its own limits. If a grounded request
    // gets 429, retry this model once without Search before moving on.
    for (const useSearch of [true, false]) {
      const endpoint =
        "https://generativelanguage.googleapis.com/v1beta/models/" +
        encodeURIComponent(model) +
        ":generateContent";
      const currentDateTime = new Intl.DateTimeFormat("en-PK", {
        timeZone: "Asia/Karachi",
        dateStyle: "full",
        timeStyle: "long"
      }).format(new Date());
      const liveContext =
        "\nCurrent date and time in Pakistan (Asia/Karachi): " +
        currentDateTime +
        ". Use this as the authoritative answer for questions about today’s date or current local time.";
      const searchFallbackNote = useSearch
        ? ""
        : "\nGoogle Search is unavailable for this attempt. Do not claim to have searched or present changing facts as verified; explain uncertainty when current information is required.";
      const systemText = systemInstruction + liveContext + searchFallbackNote;

      try {
        const upstream = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": process.env.GEMINI_API_KEY
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{
                text: audioMode
                  ? systemText + " For the latest audio message, identify the spoken words and language. Reply in the same language and writing style as the speaker. Return only a valid JSON object with exactly two string properties: transcript (a faithful transcription of the user's speech in its natural script) and reply (your helpful answer to the spoken request). Do not wrap the JSON in Markdown."
                  : systemText
              }]
            },
            contents,
            ...(useSearch ? { tools: [{ google_search: {} }] } : {}),
            generationConfig: {
              temperature: 0.7,
              maxOutputTokens: audioMode ? 1400 : 1000,
              ...(audioMode ? { responseMimeType: "application/json" } : {})
            }
          }),
          signal: AbortSignal.timeout(30000)
        });

        const payload = await upstream.json().catch(() => ({}));

        if (upstream.ok) {
          const answer = (payload.candidates?.[0]?.content?.parts || [])
            .map((part) => typeof part.text === "string" ? part.text : "")
            .join("")
            .trim();

          if (answer) {
            console.log("Gemini reply succeeded:", model, "Google Search:", useSearch);
            const grounding = payload.candidates?.[0]?.groundingMetadata || {};
            const sources = useSearch
              ? (grounding.groundingChunks || [])
                  .map((chunk) => chunk.web)
                  .filter((web) => web && typeof web.uri === "string" && web.uri.startsWith("http"))
                  .map((web) => ({ title: String(web.title || "Web source").slice(0, 180), url: web.uri }))
                  .filter((source, index, all) => all.findIndex((item) => item.url === source.url) === index)
                  .slice(0, 6)
              : [];
            return { answer, model, sources };
          }

          lastStatus = 502;
          lastMessage = "The AI model returned an empty reply.";
          console.warn("Gemini returned an empty reply from model:", model);
          break;
        }

        lastStatus = upstream.status;
        lastMessage = payload.error?.message || "The AI provider did not complete the request.";
        console.warn(
          "Gemini model " + model + " (Google Search " + (useSearch ? "on" : "off") +
          ") returned HTTP " + upstream.status + ": " + String(lastMessage).slice(0, 300)
        );

        if (upstream.status === 401 || upstream.status === 403) {
          const authError = new Error("Gemini rejected the API key. Check the key in Railway Variables.");
          authError.status = upstream.status;
          throw authError;
        }

        if (upstream.status === 429 && useSearch) {
          // Try the same model without Search: the grounding quota may be the
          // exhausted resource, while ordinary chat generation may still work.
          continue;
        }

        if ([408, 500, 502, 503, 504].includes(upstream.status)) {
          // One bounded exponential-style pause; never hammer the provider.
          await wait(1200);
          continue;
        }

        // A 429 without Search (or a non-retryable error) moves to next model.
        break;
      } catch (error) {
        if (error.status === 401 || error.status === 403) throw error;
        lastMessage = error.name === "TimeoutError" || error.name === "AbortError"
          ? "The AI model took too long to respond."
          : error.message || "Network request failed.";
        console.warn("Gemini model " + model + " attempt failed:", String(lastMessage).slice(0, 240));
        if (error.name === "TimeoutError" || error.name === "AbortError") {
          lastStatus = 504;
        }
        break;
      }
    }
  }

  const finalError = new Error(lastMessage || "All available AI models are temporarily unavailable.");
  finalError.status = lastStatus || 503;
  throw finalError;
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
    const audioBase64 = typeof body.audioBase64 === "string" ? body.audioBase64 : "";
    const audioMimeType = typeof body.audioMimeType === "string" ? body.audioMimeType.toLowerCase() : "";
    const isAudio = Boolean(audioBase64);

    if (!validId(clientKey) || !validId(conversationId)) {
      return res.status(400).json({ error: "Please refresh the page and start a new chat." });
    }
    if (isAudio) {
      const allowedAudioTypes = new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/mp3", "audio/wav", "audio/aac", "audio/opus"]);
      if (!allowedAudioTypes.has(audioMimeType)) {
        return res.status(400).json({ error: "This microphone recording format is not supported. Try Google Chrome." });
      }
      if (audioBase64.length > 5000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(audioBase64)) {
        return res.status(413).json({ error: "The voice recording is too large. Please record a shorter message." });
      }
    } else if (!message || message.length > 5000) {
      return res.status(400).json({ error: "Please enter a message between 1 and 5,000 characters." });
    }

    let conversation = await Conversation.findOne({ clientKey, conversationId });
    if (!conversation) {
      conversation = new Conversation({
        clientKey, conversationId,
        title: (message || "Voice conversation").replace(/\s+/g, " ").slice(0, 58),
        messages: []
      });
    }

    const contents = conversation.messages.slice(-14).map((item) => ({
      role: item.role === "assistant" ? "model" : "user",
      parts: [{ text: item.text }]
    }));
    if (isAudio) {
      contents.push({
        role: "user",
        parts: [
          { text: "Please listen to the attached voice message. Understand the request and respond in the same language the speaker used." },
          { inlineData: { mimeType: audioMimeType, data: audioBase64 } }
        ]
      });
    } else {
      contents.push({ role: "user", parts: [{ text: message }] });
    }

    let aiResult;
    try {
      aiResult = await generateGeminiAnswer(contents, isAudio);
    } catch (aiError) {
      console.error("All Gemini attempts failed:", aiError.message);
      if (aiError.status === 401 || aiError.status === 403) {
        return res.status(502).json({ error: "Gemini rejected the API key. Check GEMINI_API_KEY in Railway Variables." });
      }
      if (aiError.status === 429) {
        return res.status(429).json({ error: "The AI service is busy or the usage limit has been reached. Please try again shortly." });
      }
      return res.status(503).json({
        error: "Baloch AI could not reach an available Gemini model after retrying. Please try sending your message again."
      });
    }

    let answer = aiResult.answer;
    let savedUserMessage = message;
    let transcript = "";

    if (isAudio) {
      try {
        const parsed = JSON.parse(answer);
        transcript = typeof parsed.transcript === "string" ? parsed.transcript.trim() : "";
        answer = typeof parsed.reply === "string" ? parsed.reply.trim() : "";
      } catch (_error) {
        console.warn("Gemini audio response was not valid JSON; keeping a basic voice-message label.");
      }

      if (!answer) {
        return res.status(502).json({ error: "Baloch AI could not understand that recording. Please try speaking a little more clearly." });
      }
      savedUserMessage = transcript || "Voice message";
    }

    if (aiResult.sources?.length) {
      answer += "\n\nSources (Google Search):\n" + aiResult.sources
        .map((source, index) => (index + 1) + ". " + source.title + " — " + source.url)
        .join("\n");
    }

    conversation.messages.push(
      { role: "user", text: savedUserMessage, createdAt: new Date() },
      { role: "assistant", text: answer, createdAt: new Date() }
    );
    if (conversation.messages.length > 60) conversation.messages = conversation.messages.slice(-60);
    await conversation.save();

    res.json({
      answer,
      conversationId,
      title: conversation.title,
      ...(isAudio ? { transcript: savedUserMessage } : {})
    });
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

app.listen(PORT, "0.0.0.0", () => console.log("Baloch AI server listening on port " + PORT));