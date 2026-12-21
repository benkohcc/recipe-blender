// Recipe Blender API: asks Claude to invent a fusion dish and streams the answer
// back as OpenUI Lang, which the React client renders with @openuidev/react-lang.
import "dotenv/config";
import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import { openuiLibrary, openuiPromptOptions } from "@openuidev/react-ui/genui-lib";
import { fal } from "@fal-ai/client";
import { DEMO_RESPONSE } from "./demo-response.mjs";
import { PhotoPrompt } from "./photo-prompt.mjs";
import { CHEF_PROMPT, DEMO_ANSWER } from "./chef-prompt.mjs";

const PORT = Number(process.env.API_PORT ?? 8787);
const MODEL = "claude-opus-5-5";
// Fast, realistic food photos for about half a cent each (1024x576).
const IMAGE_MODEL = "fal-ai/flux-2/klein/9b";

if (process.env.FAL_KEY) fal.config({ credentials: process.env.FAL_KEY });

// Built once from the same component library the client renders with
// (openuiLibrary plus the invisible PhotoPrompt), so the model can only emit
// components the browser knows. It never changes between requests, which keeps
// it cacheable.
const SYSTEM_PROMPT = openuiLibrary.extend({ components: { add: [PhotoPrompt] } }).prompt({
  ...openuiPromptOptions,
  preamble:
    "You are Chef Blend, an inventive fusion chef. The user gives you two foods and you invent ONE original, " +
    "genuinely cookable fusion dish that combines the defining traits of both (technique, flavor base, format or " +
    "signature ingredient). You present the dish as a beautiful recipe card written in openui-lang.",
  additionalRules: [
    ...(openuiPromptOptions.additionalRules ?? []),
    "Layout the recipe card in this order inside root = Stack([...]): " +
      "(0) photo = PhotoPrompt(\"...\") as the first child of root, and its statement written right after root, before everything else; " +
      "(1) CardHeader with the dish's catchy name as title and a one-line tagline as subtitle; " +
      "(2) TagBlock of 3-5 short tags (cuisines, course, diet); " +
      "(3) a Card with InlineHeader(\"The blend\") and an EntityList whose two rows say what each source food contributes; " +
      "(4) a Card with CardHeader(\"Flavor profile\") and a RadarChart over the labels [\"Sweet\", \"Salty\", \"Sour\", \"Spicy\", \"Umami\", \"Richness\"] (scores 0-10) with three Series: the first food, the second food, and the fusion dish; " +
      "(5) an EntityList of quick facts: Prep time, Cook time, Serves, Difficulty; " +
      "(6) Tabs with TabItem \"ingredients\" (a Table with Col(\"Ingredient\") and Col(\"Amount\")) and TabItem \"method\" (Steps with 4-7 StepsItem); " +
      "(7) a TextCallout(\"info\", \"Chef's tip\", ...) with one practical tip; " +
      "(8) Buttons with exactly three remix buttons, each Button(label, @ToAssistant(instruction), \"secondary\"), e.g. make it vegetarian, make it spicier, turn it into a dessert — pick remixes that suit this dish.",
    "The PhotoPrompt description is all an image model will know about the dish, so make it literal and visual: " +
      "say what is on the plate and how it looks (shapes, colors, textures, how it is assembled), and name the visible parts of both source foods. " +
      "Avoid words an image model could misread, such as dish names, puns, 'wedge', 'royale' or 'bomb', unless you also say what the thing physically is (e.g. 'a quarter of an iceberg lettuce head').",
    "Never use Image, ImageBlock, ImageGallery, ImageText, ImageTextLarge, VisualCardBlock or any bgImageSrc: you have no real image URLs.",
    "Never use Form, Query, Mutation, Modal, EditableTable or @OpenUrl.",
    "When the user asks for a remix of a previous dish, output a complete new recipe card for the remixed dish (same layout), not a diff.",
    "If an input is not a food, playfully interpret it as a flavor or theme and still produce a dish.",
  ],
});

const client = new Anthropic();
const app = express();
app.use(express.json({ limit: "200kb" }));

function send(res, obj) {
  res.write(JSON.stringify(obj) + "\n");
}

// Streams a canned card so the UI can be tried without credentials. A remix
// only gets its name added to the title, so versions can be told apart.
async function streamDemo(res, remix, answer) {
  const label = remix ? ` (demo remix: ${String(remix).replace(/["\\]/g, "")})` : "";
  const text = answer ?? DEMO_RESPONSE.replace('CardHeader("Birria Ramen Tacos"', `CardHeader("Birria Ramen Tacos${label}"`);
  const chunks = text.match(/[\s\S]{1,24}/g) ?? [];
  for (const c of chunks) {
    send(res, { t: "text", v: c });
    await new Promise((r) => setTimeout(r, 12));
  }
  send(res, { t: "done", stop: "demo" });
  res.end();
}

app.post("/api/blend", async (req, res) => {
  const { foodA, foodB, history = [] } = req.body ?? {};
  if (!foodA || !foodB) return res.status(400).json({ error: "Pick two foods first." });

  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");

  if (process.env.DEMO_MODE === "1" || req.query.demo === "1") return streamDemo(res, history.at(-1)?.remix);

  // The first turn names the two foods; remixes replay the previous cards
  // (assistant turns) and add the remix request.
  const messages = [
    { role: "user", content: `Blend these two foods into one fusion dish:\n1. ${foodA}\n2. ${foodB}` },
    ...history.flatMap((h) => [
      { role: "assistant", content: h.card },
      { role: "user", content: `Remix it: ${h.remix}` },
    ]),
  ];

  await streamClaude(res, { system: SYSTEM_PROMPT, messages, what: "recipe" });
});

// "Ask the chef": a follow-up question about the dish on screen. The card is
// context in the first turn; earlier questions and answers in this thread are
// replayed as turns. Claude picks the answer's layout (see chef-prompt.mjs).
app.post("/api/ask", async (req, res) => {
  const { foodA, foodB, card, thread = [], question } = req.body ?? {};
  if (!card || !question?.trim()) return res.status(400).json({ error: "Ask a question about a dish first." });

  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");

  if (process.env.DEMO_MODE === "1" || req.query.demo === "1") return streamDemo(res, null, DEMO_ANSWER);

  const intro =
    `You created this fusion dish from ${foodA} and ${foodB}. Its recipe card (openui-lang, already on screen):\n` +
    `<recipe_card>\n${card}\n</recipe_card>\n\n`;
  const turns = [...thread, { q: question }];
  const messages = turns.flatMap((t, i) => [
    { role: "user", content: (i === 0 ? intro : "") + t.q },
    ...(t.a ? [{ role: "assistant", content: t.a }] : []),
  ]);

  await streamClaude(res, { system: CHEF_PROMPT, messages, what: "answer" });
});

// Streams Claude's text to the browser as NDJSON: {t:"text"}, {t:"error"},
// then {t:"done"}. Shared by recipe cards and chef answers.
async function streamClaude(res, { system, messages, what }) {
  const controller = new AbortController();
  res.on("close", () => controller.abort());

  try {
    const stream = client.beta.messages.stream(
      {
        model: MODEL,
        max_tokens: 16000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default", // if Opus 5.5 declines, the API retries on a fallback model
        output_config: { effort: "low" },
        system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
        messages,
      },
      { signal: controller.signal },
    );

    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        send(res, { t: "text", v: event.delta.text });
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") {
      const v = what === "recipe" ? "Chef Blend declined this combination. Try two different foods." : "Chef Blend declined to answer that. Try asking another way.";
      send(res, { t: "error", v });
    } else if (final.stop_reason === "max_tokens") {
      send(res, { t: "error", v: `The ${what} was cut off before it finished. Try again.` });
    }
    send(res, { t: "done", stop: final.stop_reason });
    res.end();
  } catch (err) {
    if (controller.signal.aborted) return;
    let msg = "Something went wrong talking to Claude.";
    if (err instanceof Anthropic.AuthenticationError || /credential|api key|auth/i.test(String(err?.message))) {
      msg = "No Claude credentials found. Set ANTHROPIC_API_KEY in .env (or run `ant auth login`), then restart the server. You can try the demo blend meanwhile.";
    } else if (err instanceof Anthropic.RateLimitError) {
      msg = "Rate limited by the Claude API. Wait a moment and try again.";
    } else if (err instanceof Anthropic.APIError) {
      msg = `Claude API error ${err.status}: ${err.message}`;
    } else if (err?.message) {
      msg = err.message;
    }
    console.error(`[${what}]`, err);
    send(res, { t: "error", v: msg, auth: /credentials/.test(msg) });
    send(res, { t: "done", stop: "error" });
    res.end();
  }
}

// Generates a photo of the dish from the card's title and tagline.
app.post("/api/image", async (req, res) => {
  const { description, title, subtitle } = req.body ?? {};
  if (!description && !title) return res.status(400).json({ error: "Missing dish description." });
  if (!process.env.FAL_KEY) {
    return res.status(503).json({ error: "Dish photos need a fal.ai key: add FAL_KEY to .env and restart.", missingKey: true });
  }
  // Claude's PhotoPrompt description is preferred; the card's title and
  // tagline are only a fallback. Text is ruled out so the model doesn't
  // letter the dish name onto the photo.
  const subject = description ? description : `${title}: ${subtitle ?? ""}`;
  const prompt =
    `Professional editorial food photograph. ${subject} ` +
    "A single plated serving, three-quarter angle, soft natural window light, shallow depth of field, " +
    "styled on a simple ceramic plate, garnished as described, appetizing and realistic, magazine quality. " +
    "No text, no lettering, no labels, no people, no hands.";
  try {
    const result = await fal.subscribe(IMAGE_MODEL, {
      input: { prompt, image_size: "landscape_16_9", output_format: "jpeg" },
    });
    const url = result.data?.images?.[0]?.url;
    if (!url) throw new Error("fal.ai returned no image.");
    res.json({ url, model: IMAGE_MODEL });
  } catch (err) {
    console.error("[image]", err);
    const status = err?.status ?? err?.response?.status;
    const msg =
      status === 401 || status === 403
        ? "fal.ai rejected the key in FAL_KEY. Check it and restart."
        : `Couldn't generate the photo: ${err?.message ?? "unknown error"}`;
    res.status(502).json({ error: msg });
  }
});

app.listen(PORT,() => console.log(`Recipe Blender API on http://localhost:${PORT}`));
