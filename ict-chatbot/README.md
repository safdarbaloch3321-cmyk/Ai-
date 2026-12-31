# Baloch AI — Multilingual ICT Chatbot

Baloch AI is a web-based general-purpose chatbot for an ICT project. It understands Urdu script, Roman Urdu and English, and can automatically mirror the language used by the visitor.

## Features

- Multilingual chat: Urdu, Roman Urdu and English.
- Fully automatic language detection on every message. No language selector is needed; Baloch AI mirrors Urdu script, Roman Urdu, English and other supported languages.
- Multi-turn conversations with saved chat history.
- Voice chat: record a short spoken message, let Gemini identify the language and transcribe it, then hear Baloch AI read its answer aloud.
- Individual assistant replies can also be read aloud with the Listen control.
- When asked who created it, Baloch AI identifies Safdar Baloch as its creator.
- MongoDB persistence on Railway.
- Responsive desktop and mobile interface.
- API key kept on the server in Railway environment variables.
- Basic request limits, input validation and security headers.

## Using voice chat

1. Open Baloch AI over its Railway HTTPS address.
2. Select **Talk to Baloch AI** and allow microphone access in the browser.
3. Speak naturally, then select **Send voice**. A recording is also sent automatically when the 15-second recording limit is reached.
4. Baloch AI transcribes the spoken request, replies in the detected language and reads the answer aloud.
5. Voice chat begins listening for the next turn after the reply. Select **Stop listening** to end the session.
6. Use **Listen** under any assistant reply to hear it again.

Voice recordings are sent to the Gemini API for processing. Baloch AI stores the recognized transcript and assistant reply in MongoDB, not the original recording. Spoken playback uses voices available in the browser/operating system; availability and Urdu pronunciation can vary by device.

## Technology

- Node.js and Express
- Google Gemini API
- MongoDB with Mongoose
- HTML, CSS and browser JavaScript
- Railway hosting and deployment

## Run locally

1. Install Node.js 20 or later.
2. Open this folder in a terminal.
3. Run npm install.
4. Copy .env.example to .env and fill in GEMINI_API_KEY and MONGODB_URI.
5. Run npm start.
6. Open http://localhost:3000.

Never commit your .env file or publish an API key.

## Railway deployment

The app is designed to run from this folder as the service root directory.

Add these variables to the app service:

- GEMINI_API_KEY — your private Gemini API key.
- GEMINI_MODEL — optional; defaults to gemini-3.5-flash-lite. Baloch AI retries temporary failures and falls back to gemini-3.8-flash.
- MONGODB_URI — use the MongoDB service's private connection URL, with the database name and admin authentication source appended.

Example variable reference, assuming the database service is named MongoDB:

\${{MongoDB.MONGO_URL}}/ict_chatbot?authSource=admin

Keep MongoDB and the app service in the same Railway project so the private network reference works.

## Important notes

- The app answers general questions using the connected model. No AI system can guarantee a correct answer to every possible question.
- Voice chat requires a modern browser that supports microphone recording and speech synthesis. The browser will ask for microphone permission.
- Voice messages are sent to the Gemini API for understanding and transcription. The app saves the recognized transcript and the assistant reply in MongoDB; it does not save the original audio recording.
- Live web search is not included in this version, so do not treat it as a live-news or real-time research service.
- Conversation history is stored in MongoDB and associated with a random browser-session ID. This is a classroom demo, not a full user-account or multi-tenant production system.
- Do not enter passwords, API keys, financial details or other sensitive personal information into the public demo.
- Usage limits or charges may apply to the AI provider and hosting platform. Check each account's current terms and usage dashboard.