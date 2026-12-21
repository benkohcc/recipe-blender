# Recipe Blender

Pick two foods and Claude invents a fusion dish you could cook tonight: a recipe card with a photo,
then a chef you can keep asking questions. The whole interface Claude returns is **generative UI**,
built with [OpenUI](https://www.openui.com).

> **This is a test of generative UI, not a cooking product.** Food is just a friendly subject for
> trying out the technique. The recipes are invented by Claude and haven't been cooked or checked,
> and nutrition figures are rough estimates.

![Croissant + Butter chicken blended into "Makhani Croissants", with a generated photo of the dish](docs/screenshots/01-blend.jpg)

## What generative UI means

In a normal app, developers design every screen in advance and the AI only fills in the text. With
**generative UI**, the AI also decides what the screen should be: a chart for numbers, a table for
comparing options, a form when it needs more from you, or just a sentence when that's enough. The
interface is built fresh for each answer.

That raises questions this prototype set out to answer:

- Can a model build useful screens reliably, while it streams?
- Does it pick the right layout for each question without being told?
- Can the result stay on-brand and safe, using only approved components?
- Is it worth it compared with designing the screens by hand?

The answers are in [What the prototype showed](#what-the-prototype-showed).

## The concept

Recipe Blender is a prototype for one question: **what changes when the model chooses the UI, not
just the words?**

Most AI apps fix the layout at build time and let the model fill in text. Here, Claude writes
OpenUI Lang, a short language that names components (`Table`, `Tabs`, `RadarChart`, `Form`,
`Buttons`…). The browser parses it as it streams and draws each piece with the app's own React
components and theme. Claude decides what goes on screen; the app decides what it looks like and
what it's allowed to do.

The app tests that idea in two deliberately different ways:

| | The recipe card | Ask the chef |
|---|---|---|
| What it is | The fusion dish Claude invents from your two foods | Follow-up questions about that dish |
| Layout | Fixed: the same sections every time | Open: Claude picks a layout per question |
| What it shows | OpenUI's mechanics: live streaming, themed components, remix buttons | OpenUI's real case: UI you couldn't plan in advance |
| Hand-coded instead? | Easy. A fixed card is simple to build yourself | Hard. You'd need a component and routing for every kind of answer |

### 1. Blend

Choose two foods from the grid, type your own, or hit **Surprise me**. Claude streams back a recipe
card:

- dish name, tagline and cuisine tags
- what each food brings to the dish
- a flavor radar: food A vs. food B vs. the fusion
- quick facts, then Ingredients and Method tabs
- a chef's tip
- three remix buttons Claude writes for this dish, like "Make it vegetarian"

![The flavor radar, quick facts and Ingredients tab of the Makhani Croissants card](docs/screenshots/02-card.jpg)

The first food is always chili orange and the second mint, everywhere: the slots, the tiles, the
plate and the radar.

### 2. See it

While the card streams, fal.ai generates a photo of the dish. Claude writes a literal description of
what a camera would see, in a hidden component near the top of the card, so the photo starts within
a second or two and is usually ready before the card finishes.

### 3. Remix

Each remix button sends the card back to Claude, which returns a whole new version. Versions line up
in a trail above the card; you can jump back to any of them, and each keeps its own photo.

### 4. Ask the chef

Under the card, ask anything about the dish. Each answer gets the layout that suits the question:

| You ask | Claude shows |
|---|---|
| "Can I make it the day before?" | Two sentences and a tip. Plain text when that's best |
| "Give me 3 other ways to blend these" | A recommendation, option cards and a comparison table |
| "Plan a dinner party for 8" | Tabs for the menu, a grouped shopping list and a timeline |
| "What can I make with what's in my fridge?" | A form; submit it and Claude builds a dish from your answers |
| "Make it fit my diet" | A form asking about your diet, or a picker that swaps the ingredient table instantly, without asking Claude again |
| "How healthy is this?" | A short answer, a nutrition chart and a takeaway |

Buttons and forms inside an answer go back to the app, which passes your choices to Claude for the
next answer.

The same question can get a different layout on another run; the diet question has produced both a
form and an instant switch.

These are real answers about the Makhani Croissants, each in a layout Claude chose:

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/03-chef-quick-answer.jpg" alt="A quick answer: two sentences, a make-ahead tip and one follow-up button"><br><sub><b>Quick question, short answer.</b> "Can I make it the day before?" gets text and a tip, nothing more.</sub></td>
    <td width="50%"><img src="docs/screenshots/04-chef-options.jpg" alt="Three alternative dishes as option cards, a comparison table and pick buttons"><br><sub><b>Options to compare.</b> A recommendation, three option cards, a comparison table and a button for each.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/05-chef-party-plan.jpg" alt="A dinner party plan with tabs for menu, prep timeline, shopping list and drinks"><br><sub><b>A plan with parts.</b> Tabs for the menu, prep timeline, shopping list and drinks.</sub></td>
    <td><img src="docs/screenshots/06-chef-form.jpg" alt="A form with diet chips and text fields for allergies and other needs"><br><sub><b>Claude needs more from you.</b> A form; submitting it sends your answers back to Claude.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/07-chef-nutrition.jpg" alt="A nutrition bar chart, a table of estimates and a takeaway callout"><br><sub><b>Numbers.</b> A chart of estimated daily values, a table and the main takeaway.</sub></td>
    <td></td>
  </tr>
</table>

## What the prototype showed

From real runs with Claude Opus 5.5:

- **Output was reliable.** Every card and answer we tested parsed cleanly with OpenUI's own parser.
  Cards take about 13–19 seconds; chef answers about 2–16.
- **Choosing a layout needs guidance.** OpenUI tells the model how to use each component, but not
  which layout fits which kind of question. Without our layout guide, Claude over-built simple
  answers and lost track of which dish "this" meant. Rules in [chef-prompt.mjs](chef-prompt.mjs)
  fixed both.
- **Claude follows examples closely.** Answers for comparisons, forms and the diet switch closely
  copy the four examples in the guide. Good results here come from OpenUI plus a written guide and
  examples, not the model's judgment alone.
- **OpenUI's limits showed up.** It hard-codes its font, Tabs jumped to the last tab while
  streaming, and chart colors needed a custom palette. Each took a small override in
  [src/library.jsx](src/library.jsx). Its component list also adds about 9–10K tokens to every
  request, which prompt caching makes cheaper.
- **It's worth it where layouts can't be planned.** For the fixed recipe card, hand-built React
  would be simpler. For the chef's open-ended answers, generative UI did something a fixed design
  couldn't: a different, fitting screen for each question.
- **Interactivity has limits.** `$variables` can switch between versions Claude wrote out in full,
  but OpenUI Lang has no arithmetic, so a slider can't scale ingredient amounts.

## Run it

```bash
npm install
ant auth login          # Claude sign-in (or: uncomment ANTHROPIC_API_KEY in .env)
cp .env.example .env    # then set FAL_KEY for dish photos
npm run dev             # web on http://localhost:5173, API on :8787
```

- Claude usage is billed as API credits to the Claude Console organization you sign in with, not a
  claude.ai plan. A blend costs a few cents; chef answers cost more as the thread grows.
- Photos cost about half a cent each on fal.ai. Without `FAL_KEY`, everything else works and a note
  says photos are off.
- `npm run demo` streams a canned card and chef answer instead of calling Claude. It still makes a
  dish photo if `FAL_KEY` is set.

## How it fits together

| File | Role |
|---|---|
| [server.mjs](server.mjs) | Express API. `/api/blend` (cards and remixes), `/api/ask` (chef answers) and `/api/image` (photos). Streams Claude's text to the browser as NDJSON |
| [chef-prompt.mjs](chef-prompt.mjs) | The chef's instructions: the layout guide, the four examples and `$variables` turned on |
| [photo-prompt.mjs](photo-prompt.mjs) | The hidden `PhotoPrompt` component Claude uses to describe the photo |
| [src/App.jsx](src/App.jsx) | The picker, the card, the version trail and the chef thread. Renders streams with OpenUI's `<Renderer>` |
| [src/library.jsx](src/library.jsx) | OpenUI's built-in components plus `PhotoPrompt`, a Tabs fix and the app's theme |
| [demo-response.mjs](demo-response.mjs) | The canned card for demo mode |

- **Model:** `claude-opus-5-5` at low effort for speed, with Anthropic's server-side fallback turned
  on in case a request is declined.
- **Prompts:** both are generated from OpenUI's component library, so Claude can only use components
  the browser knows how to draw. The card prompt adds fixed layout rules; the chef prompt adds the
  layout guide.
- **Actions:** remix buttons and chef buttons are `@ToAssistant(...)` actions. `onAction` in
  `App.jsx` sends them back to Claude, with any form choices and `$variable` values as
  "Form answers:" lines.
- **Threads** live only in the page. Each card version has its own; a reload clears them.
- If you edit the examples in `chef-prompt.mjs`, check they still parse with OpenUI's
  `createParser`.
