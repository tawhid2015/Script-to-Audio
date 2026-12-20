import "dotenv/config";
import express, { type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === "production";

// Dedicated v1beta client for Gemini 3.8 TTS models
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

const ALLOWED_VOICES = new Set([
  "Kore",
  "Puck",
  "Charon",
  "Fenrir",
  "Zephyr",
  "Aoede",
  "Leda",
  "Orus",
  "Sulafat",
  "Vindemiatrix",
  "Algieba",
  "Iapetus",
]);

const ALLOWED_MODELS = new Set([
  "gemini-3.8-flash-lite-tts",
  "gemini-3.8-flash-tts",
]);

const STYLE_PROMPTS: Record<string, string> = {
  documentary:
    "Natural, warm, authentic Bangladeshi Bangla narrator. Unhurried human cadence, clear pronunciation of conjuncts, gentle breath pauses at dari and commas, calm documentary tone with zero robotic flatness.",
  audiobook:
    "Intimate, soulful Bangla audiobook storyteller. Smooth expressive intonation, subtle emotional shading, natural human breathing and rhythmic pauses between sentences.",
  news:
    "Crisp, poised, authoritative Bangla broadcast news anchor. Clean articulation, steady pacing, natural sentence endings, refined studio warmth.",
  conversational:
    "Relaxed, friendly everyday Bangla speaker talking directly to a close listener. Warm approachable voice, natural flow, organic phrasing and light pauses.",
  storytelling:
    "Vivid, engaging Bangla literary narrator. Rich vocal warmth, dynamic emphasis on key phrases, expressive pauses that bring scenes to life without sounding theatrical.",
};

interface TtsRequestBody {
  text?: string;
  voice?: string;
  style?: string;
  customStyle?: string;
  language?: string;
  model?: string;
}

function getEffectiveStyle(style?: string, customStyle?: string): string {
  const custom = (customStyle || "").trim().slice(0, 320);
  if (custom) {
    return `${custom} Speak in natural, human-like Bangla with realistic breath pauses and smooth prosody.`;
  }
  return STYLE_PROMPTS[style || "documentary"] || STYLE_PROMPTS.documentary;
}

function extractApiErrorMessage(err: unknown): { status: number; message: string } {
  if (err && typeof err === "object") {
    const anyErr = err as {
      status?: number;
      statusCode?: number;
      code?: number | string;
      message?: string;
      error?: { message?: string; code?: number; status?: string };
    };
    const status =
      (typeof anyErr.status === "number" && anyErr.status) ||
      (typeof anyErr.statusCode === "number" && anyErr.statusCode) ||
      (typeof anyErr.error?.code === "number" && anyErr.error.code) ||
      500;
    const rawMsg = anyErr.error?.message || anyErr.message || String(err);
    if (status === 401 || status === 403 || rawMsg.includes("API_KEY_INVALID") || rawMsg.includes("PERMISSION_DENIED")) {
      return {
        status: status >= 400 && status < 600 ? status : 403,
        message: "API key rejected or missing. Please verify your key in Settings > Secrets.",
      };
    }
    if (status === 429 || rawMsg.includes("RESOURCE_EXHAUSTED")) {
      return {
        status: 429,
        message: "Rate limit or quota reached while generating audio. Pausing briefly before retrying.",
      };
    }
    return { status: status >= 400 && status < 600 ? status : 500, message: rawMsg };
  }
  return { status: 500, message: String(err) };
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function synthesizeWithGeminiTts(params: {
  text: string;
  voice: string;
  stylePrompt: string;
  model: string;
  language: string;
}): Promise<{ data: string; mimeType: string }> {
  const { text, voice, stylePrompt, model, language } = params;

  const languageCandidates = [language, "bn", undefined].filter(
    (v, idx, arr) => arr.indexOf(v) === idx
  );

  let lastError: unknown;

  for (let langIdx = 0; langIdx < languageCandidates.length; langIdx++) {
    const langCandidate = languageCandidates[langIdx];

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const speechConfigItem: { voice: string; language?: string } = { voice };
        if (langCandidate) {
          speechConfigItem.language = langCandidate;
        }

        const interaction = await audioAi.interactions.create({
          model,
          input: [
            {
              type: "text",
              text,
              annotations: [
                {
                  type: "speech_metadata",
                  style: stylePrompt,
                },
              ],
            },
          ],
          response_format: { type: "audio" },
          generation_config: {
            speech_config: [speechConfigItem],
          },
          store: false,
        });

        let audioData = interaction.output_audio?.data;
        let audioMime = interaction.output_audio?.mime_type || "audio/wav";

        if (!audioData && Array.isArray(interaction.steps)) {
          for (const step of interaction.steps) {
            if (step.type === "model_output" && Array.isArray(step.content)) {
              for (const block of step.content) {
                if (block.type === "audio" && block.data) {
                  audioData = block.data;
                  audioMime = block.mime_type || audioMime;
                  break;
                }
              }
            }
            if (audioData) break;
          }
        }

        if (!audioData) {
          throw new Error("Voice synthesis returned no audio data for this text chunk.");
        }

        return { data: audioData, mimeType: audioMime };
      } catch (err) {
        lastError = err;
        const { status, message } = extractApiErrorMessage(err);

        // If language code was rejected, try next language candidate immediately
        if (
          status === 400 &&
          langIdx < languageCandidates.length - 1 &&
          /language|locale|bn-BD|bn-IN|speech_config/i.test(message)
        ) {
          break;
        }

        // If annotations / speech_metadata rejected on a fallback pass, abort retrying same shape
        if (isRetryableStatus(status) && attempt < 2) {
          const delayMs = 900 * Math.pow(2, attempt) + Math.floor(Math.random() * 350);
          await sleep(delayMs);
          continue;
        }

        throw err;
      }
    }
  }

  throw lastError || new Error("Speech synthesis failed.");
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      hasApiKey: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  app.post("/api/tts/chunk", async (req: Request, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({
          error: "Gemini API key is not configured. Please check Settings > Secrets.",
        });
        return;
      }

      const body = (req.body || {}) as TtsRequestBody;
      const text = typeof body.text === "string" ? body.text.trim() : "";

      if (!text) {
        res.status(400).json({ error: "Text chunk cannot be empty." });
        return;
      }
      if (text.length > 3500) {
        res.status(400).json({ error: "Text chunk exceeds 3500 characters. Split into smaller segments." });
        return;
      }

      const voice = typeof body.voice === "string" && ALLOWED_VOICES.has(body.voice) ? body.voice : "Kore";
      const model =
        typeof body.model === "string" && ALLOWED_MODELS.has(body.model)
          ? body.model
          : "gemini-3.8-flash-lite-tts";
      const language =
        body.language === "bn-IN" || body.language === "bn-BD" ? body.language : "bn-BD";
      const stylePrompt = getEffectiveStyle(body.style, body.customStyle);

      const result = await synthesizeWithGeminiTts({
        text,
        voice,
        stylePrompt,
        model,
        language,
      });

      res.json({
        audioBase64: result.data,
        mimeType: result.mimeType,
        voice,
        model,
        language,
      });
    } catch (err) {
      const { status, message } = extractApiErrorMessage(err);
      console.error("[TTS Error]", status, message);
      res.status(status).json({ error: message });
    }
  });

  app.post("/api/tts/preview", async (req: Request, res: Response) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({
          error: "Gemini API key is not configured. Please check Settings > Secrets.",
        });
        return;
      }

      const body = (req.body || {}) as TtsRequestBody;
      const voice = typeof body.voice === "string" && ALLOWED_VOICES.has(body.voice) ? body.voice : "Kore";
      const model =
        typeof body.model === "string" && ALLOWED_MODELS.has(body.model)
          ? body.model
          : "gemini-3.8-flash-lite-tts";
      const language =
        body.language === "bn-IN" || body.language === "bn-BD" ? body.language : "bn-BD";
      const stylePrompt = getEffectiveStyle(body.style, body.customStyle);

      const sampleText =
        typeof body.text === "string" && body.text.trim().length > 0 && body.text.trim().length <= 400
          ? body.text.trim()
          : "নমস্কার। কথা স্টুডিওতে আপনাকে স্বাগতম। আপনার দীর্ঘ বাংলা স্ক্রিপ্ট এখন স্বাভাবিক ও প্রাঞ্জল কণ্ঠে শোনা যাবে।";

      const result = await synthesizeWithGeminiTts({
        text: sampleText,
        voice,
        stylePrompt,
        model,
        language,
      });

      res.json({
        audioBase64: result.data,
        mimeType: result.mimeType,
        voice,
        model,
      });
    } catch (err) {
      const { status, message } = extractApiErrorMessage(err);
      console.error("[TTS Preview Error]", status, message);
      res.status(status).json({ error: message });
    }
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== "true",
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("*", (_req: Request, res: Response) => {
      const indexFile = path.join(distPath, "index.html");
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build output missing. Run npm run build first.");
      }
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Kotha server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
