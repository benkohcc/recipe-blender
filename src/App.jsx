import { useEffect, useMemo, useRef, useState } from "react";
import { Renderer } from "@openuidev/react-lang";
import { ThemeProvider } from "@openuidev/react-ui";
import { library, theme } from "./library.jsx";
import { FOODS } from "./foods.js";

const emojiFor = (name) => FOODS.find((f) => f.name.toLowerCase() === name?.toLowerCase())?.emoji ?? "🍽️";

// Claude writes PhotoPrompt("...") right after root, so it arrives within a
// second or two. Matching only the finished call (closing paren included) lets
// the photo start while the rest of the card streams. The dish's
// CardHeader("Title", "Tagline") comes next and is the fallback.
const PHOTO_RE = /PhotoPrompt\("((?:[^"\\]|\\.)*)"\)/;
const HEADER_RE = /CardHeader\("((?:[^"\\]|\\.)*)",\s*"((?:[^"\\]|\\.)*)"\)/;
// Starter questions for "Ask the chef", each needing a different layout.
const SUGGESTIONS = [
  "Give me 3 other ways to blend these",
  "Plan a dinner party for 8 around this dish",
  "What can I make with what's in my fridge?",
  "Make it fit my diet",
  "How healthy is this?",
  "Can I make it the day before?",
];

// Reads an NDJSON stream from the server ({t:"text"|"error"|"done"}) and
// returns { error, auth } once it ends. Throws on network failure or abort.
async function streamNdjson(url, body, signal, onText) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const b = await res.json().catch(() => ({}));
    return { error: b.error ?? `Server error ${res.status}` };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let error = null;
  let auth = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.t === "text") onText(msg.v);
      else if (msg.t === "error") {
        error = msg.v;
        auth = Boolean(msg.auth);
      }
    }
  }
  return { error, auth };
}

// Turns an OpenUI action's form state into "- field: value" lines for Claude.
// Shape: { formName: { field: { value, componentType } }, $var: value }.
function describeAnswers(event) {
  const state = event.formState ?? {};
  const lines = [];
  const add = (key, raw) => {
    const v = raw && typeof raw === "object" && "value" in raw ? raw.value : raw;
    let text;
    if (Array.isArray(v)) text = v.join(", ");
    else if (v && typeof v === "object") text = Object.keys(v).filter((k) => v[k] === true).join(", ");
    else text = v == null ? "" : String(v);
    if (text) lines.push(`- ${key}: ${text}`);
  };
  const form = event.formName ? state[event.formName] : null;
  if (form && typeof form === "object") for (const [k, v] of Object.entries(form)) add(k, v);
  for (const [k, v] of Object.entries(state)) if (k.startsWith("$")) add(k.slice(1), v);
  return lines;
}

const unquote = (s) => {
  try {
    return JSON.parse(`"${s}"`);
  } catch {
    return s;
  }
};

export default function App() {
  const [slots, setSlots] = useState([null, null]);
  const [query, setQuery] = useState("");
  // Finished cards for the current blend: [{ card, remix, gen }]. remix is null
  // for the original; gen links a version to its photo.
  const [versions, setVersions] = useState([]);
  const [active, setActive] = useState(0);
  const [blendFoods, setBlendFoods] = useState(null);
  const [live, setLive] = useState("");
  const [liveGen, setLiveGen] = useState(0);
  const [pending, setPending] = useState(null);
  // Index of the version a running stream builds on (-1 for a fresh blend).
  const [pendingBase, setPendingBase] = useState(-1);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState(null);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [images, setImages] = useState({}); // gen -> { status, url, error }
  // "Ask the chef": finished follow-ups per card version (keyed by gen), the
  // one streaming now, and the last failure.
  const [threads, setThreads] = useState({}); // gen -> [{ q, shown, a }]
  const [asking, setAsking] = useState(null); // { gen, shown, text }
  const [askError, setAskError] = useState(null); // { gen, msg }
  const [askText, setAskText] = useState("");
  const abortRef = useRef(null);
  const demoRef = useRef(false);
  const genRef = useRef(0);

  const [foodA, foodB] = slots;
  const busy = streaming || Boolean(asking);
  const ready = foodA && foodB && !busy;
  const card = streaming ? live : versions[active]?.card ?? "";
  const shownGen = streaming ? liveGen : versions[active]?.gen;
  const photo = shownGen ? images[shownGen] : null;
  const plateFoods = card || streaming ? blendFoods ?? slots : slots;

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? FOODS.filter((f) => f.name.toLowerCase().includes(q)) : FOODS;
  }, [query]);

  function addFood(name) {
    const clean = name.trim();
    if (!clean || slots.includes(clean)) return;
    setSlots(([a, b]) => (!a ? [clean, b] : !b ? [a, clean] : [a, clean]));
  }

  function toggleFood(name) {
    if (slots.includes(name)) setSlots((s) => s.map((v) => (v === name ? null : v)));
    else addFood(name);
  }

  function surprise() {
    const pool = [...FOODS].sort(() => Math.random() - 0.5);
    setSlots([pool[0].name, pool[1].name]);
  }

  // what: { description } from PhotoPrompt, or { title, subtitle } as fallback.
  async function requestImage(gen, what) {
    setImages((s) => ({ ...s, [gen]: { status: "loading" } }));
    try {
      const res = await fetch("/api/image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(what),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.url) {
        const alt = what.description ?? `${what.title}: ${what.subtitle}`;
        setImages((s) => ({ ...s, [gen]: { status: "done", url: body.url, alt } }));
      } else {
        setImages((s) => ({
          ...s,
          [gen]: { status: body.missingKey ? "missing" : "error", error: body.error ?? `Photo failed (${res.status}).` },
        }));
      }
    } catch {
      setImages((s) => ({ ...s, [gen]: { status: "error", error: "Couldn't reach the server for the photo." } }));
    }
  }

  // Streams one card. On a clean finish it becomes a new version after
  // `baseIndex`, replacing any versions that came after it.
  async function run({ foods, history, remix, baseIndex, demo = false }) {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const gen = ++genRef.current;
    setLiveGen(gen);
    setBlendFoods(foods);
    setLive("");
    setError(null);
    setNeedsAuth(false);
    setPending(remix ?? "Original");
    setPendingBase(baseIndex);
    setStreaming(true);
    // On small screens the result sits below the picker: bring it into view.
    if (window.matchMedia("(max-width: 860px)").matches) {
      const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      document.querySelector(".stage")?.scrollIntoView({ behavior: smooth ? "smooth" : "auto" });
    }

    let text = "";
    let failed = false;
    let photoAsked = false;
    const maybeAskPhoto = () => {
      if (photoAsked) return;
      const photo = text.match(PHOTO_RE);
      const header = text.match(HEADER_RE);
      if (photo) {
        photoAsked = true;
        requestImage(gen, { description: unquote(photo[1]) });
      } else if (header) {
        // PhotoPrompt should have come before the header; it didn't.
        photoAsked = true;
        requestImage(gen, { title: unquote(header[1]), subtitle: unquote(header[2]) });
      }
    };

    try {
      const res = await fetch(`/api/blend${demo ? "?demo=1" : ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ foodA: foods[0], foodB: foods[1], history }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? `Server error ${res.status}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          if (msg.t === "text") {
            text += msg.v;
            setLive(text);
            maybeAskPhoto();
          } else if (msg.t === "error") {
            failed = true;
            setError(msg.v);
            if (msg.auth) setNeedsAuth(true);
          }
        }
      }
    } catch (e) {
      if (e.name === "AbortError") return;
      failed = true;
      setError(e.message || "Could not reach the server. Is it running?");
    } finally {
      if (abortRef.current === ctrl) {
        setStreaming(false);
        setPending(null);
      }
    }

    if (!failed && text.trim()) {
      setVersions((v) => [...v.slice(0, baseIndex + 1), { card: text, remix: remix ?? null, gen }]);
      setActive(baseIndex + 1);
    }
  }

  function blend({ demo = false } = {}) {
    demoRef.current = demo;
    run({ foods: [foodA, foodB], history: [], remix: null, baseIndex: -1, demo });
  }

  // Remix buttons in the generated card use @ToAssistant(...); OpenUI delivers
  // them here as "continue_conversation" actions. The remix applies to the
  // version on screen, and the chain of versions up to it is sent as history.
  function onAction(event) {
    if (event.type !== "continue_conversation" || streaming || !versions[active]) return;
    const remix = event.humanFriendlyMessage || event.params?.message;
    if (!remix) return;
    const history = versions.slice(0, active + 1).map((v, i, arr) => ({
      card: v.card,
      remix: i + 1 < arr.length ? arr[i + 1].remix : remix,
    }));
    run({ foods: blendFoods, history, remix, baseIndex: active, demo: demoRef.current });
  }

  // Sends a follow-up about the version on screen. `question` goes to Claude;
  // `shown` is what the thread displays (form answers summarized).
  async function ask(question, shown = question) {
    const v = versions[active];
    if (!v || busy || !question.trim()) return;
    const thread = threads[v.gen] ?? [];
    setAskError(null);
    setAsking({ gen: v.gen, shown, text: "" });
    let text = "";
    let error = null;
    try {
      const r = await streamNdjson(
        `/api/ask${demoRef.current ? "?demo=1" : ""}`,
        { foodA: blendFoods[0], foodB: blendFoods[1], card: v.card, thread: thread.map(({ q, a }) => ({ q, a })), question },
        undefined,
        (chunk) => {
          text += chunk;
          setAsking((cur) => cur && { ...cur, text });
        },
      );
      error = r.error;
    } catch (e) {
      error = e.message || "Could not reach the server. Is it running?";
    }
    if (!error && text.trim()) {
      setThreads((t) => ({ ...t, [v.gen]: [...(t[v.gen] ?? []), { q: question, shown, a: text }] }));
    } else {
      setAskError({ gen: v.gen, msg: error ?? "No answer came back. Try again." });
    }
    setAsking(null);
  }

  // Buttons and forms inside an answer arrive as "continue_conversation"
  // actions; form answers and $variables ride along as text for Claude.
  function onAnswerAction(event) {
    if (event.type !== "continue_conversation" || busy) return;
    const msg = event.humanFriendlyMessage || event.params?.message;
    if (!msg) return;
    const lines = describeAnswers(event);
    if (!lines.length) return ask(msg);
    ask(`${msg}\n\nForm answers:\n${lines.join("\n")}`, `${msg} (${lines.map((l) => l.slice(2)).join("; ")})`);
  }

  // Bring a new question into view as its answer starts.
  useEffect(() => {
    if (asking && !asking.text) document.querySelector(".turn.live")?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [asking]);

  const chefGen = streaming ? null : versions[active]?.gen;
  const turns = chefGen
    ? [
        ...(threads[chefGen] ?? []).map((t) => ({ shown: t.shown, a: t.a, live: false })),
        ...(asking?.gen === chefGen ? [{ shown: asking.shown, a: asking.text, live: true }] : []),
      ]
    : [];

  // While a card streams, show only the versions it will keep: none for a
  // fresh blend, and nothing after the one being remixed. If the stream
  // fails, `versions` is unchanged and the full trail comes back.
  const trailVersions = streaming ? versions.slice(0, pendingBase + 1) : versions;
  const showTrail = trailVersions.length > 1 || (streaming && trailVersions.length > 0);
  const hasResult = Boolean(card);

  return (
    <div className="app">
      <aside className="panel">
        <header className="brand">
          <span className="mark" aria-hidden>
            <i className="mark-a" />
            <i className="mark-b" />
          </span>
          <span className="brand-name">Recipe Blender</span>
        </header>
        <p className="lede">Choose two foods. Claude turns them into one dish you can cook tonight.</p>

        <div className="slots">
          {[0, 1].map((i) => (
            <div key={i} className={`slot slot-${i ? "b" : "a"} ${slots[i] ? "filled" : ""}`}>
              <span className="slot-dot" aria-hidden />
              {slots[i] ? (
                <>
                  <span className="slot-emoji" aria-hidden>{emojiFor(slots[i])}</span>
                  <span className="slot-name">{slots[i]}</span>
                  <button
                    className="slot-clear"
                    onClick={() => setSlots((s) => s.map((v, j) => (j === i ? null : v)))}
                    aria-label={`Remove ${slots[i]}`}
                  >
                    ×
                  </button>
                </>
              ) : (
                <span className="slot-empty">{i ? "Second food" : "First food"}</span>
              )}
            </div>
          ))}
        </div>

        <form
          className="search"
          onSubmit={(e) => {
            e.preventDefault();
            const exact = FOODS.find((f) => f.name.toLowerCase() === query.trim().toLowerCase());
            addFood(exact ? exact.name : query);
            setQuery("");
          }}
        >
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search, or type any food and press Enter"
            maxLength={60}
            aria-label="Search foods or add your own"
          />
        </form>

        <div className="tiles" role="list">
          {matches.map((f) => {
            const idx = slots.indexOf(f.name);
            return (
              <button
                key={f.name}
                role="listitem"
                className={`tile ${idx === 0 ? "on-a" : idx === 1 ? "on-b" : ""}`}
                onClick={() => toggleFood(f.name)}
                aria-pressed={idx >= 0}
              >
                <span className="tile-emoji" aria-hidden>{f.emoji}</span>
                <span className="tile-name">{f.name}</span>
              </button>
            );
          })}
          {matches.length === 0 && (
            <p className="tiles-empty">
              Press Enter to add “{query.trim()}” as a food.
            </p>
          )}
        </div>

        <div className="actions">
          <button type="button" className="ghost" onClick={surprise} disabled={busy}>
            Surprise me
          </button>
          <button className="blend" disabled={!ready} onClick={() => blend()}>
            {streaming ? "Blending…" : foodA && foodB ? `Blend ${foodA} + ${foodB}` : "Pick two foods"}
          </button>
        </div>

        <p className="credits">Recipes by Claude, photos by fal.ai, rendered with <a href="https://www.openui.com" target="_blank" rel="noreferrer">OpenUI</a>.</p>
      </aside>

      <main className="stage">
        {!hasResult && (
          <div className="empty">
            <Plate foods={plateFoods} spinning={streaming} />
            <p className="empty-text" aria-live="polite">
              {streaming
                ? pending && pending !== "Original"
                  ? `Remixing: ${pending}`
                  : `Inventing a dish from ${plateFoods[0]} and ${plateFoods[1]}…`
                : foodA && foodB
                  ? `Ready when you are: ${foodA} meets ${foodB}.`
                  : "Pick two foods to start."}
            </p>
            {error && <ErrorBox error={error} needsAuth={needsAuth} onDemo={() => blend({ demo: true })} />}
          </div>
        )}

        {hasResult && (
          <div className="result">
            <Photo photo={photo} foods={plateFoods} />

            {showTrail && (
              <nav className="trail" aria-label="Versions">
                {trailVersions.map((v, i) => (
                  <button
                    key={i}
                    className={`trail-step ${!streaming && i === active ? "on" : ""}`}
                    disabled={busy}
                    onClick={() => setActive(i)}
                    aria-current={!streaming && i === active ? "true" : undefined}
                  >
                    {v.remix ?? "Original"}
                  </button>
                ))}
                {streaming && pending && <span className="trail-step making">{pending}…</span>}
                {!streaming && active < versions.length - 1 && (
                  <span className="trail-hint">Remixing this version replaces the ones after it.</span>
                )}
              </nav>
            )}

            {error && <ErrorBox error={error} needsAuth={needsAuth} onDemo={() => blend({ demo: true })} />}

            <article className="card-wrap">
              <ThemeProvider mode="light" lightTheme={theme}>
                {/* Keyed by generation, which a live stream shares with the
                    version it becomes: the same Renderer sees isStreaming turn
                    false, so OpenUI records the stream as finished, not
                    interrupted. Switching versions changes gen and remounts. */}
                <Renderer
                  key={`g${shownGen}`}
                  response={card}
                  library={library}
                  isStreaming={streaming}
                  onAction={asking ? undefined : onAction}
                  onError={(errs) => errs.length && console.warn("OpenUI parse errors", errs)}
                />
              </ThemeProvider>
            </article>

            {chefGen && (
              <section className="chef" aria-label="Ask the chef">
                {turns.map((t, i) => (
                  <Turn key={`${chefGen}-${i}`} turn={t} onAction={onAnswerAction} />
                ))}
                {askError?.gen === chefGen && <ErrorBox error={askError.msg} />}

                <form
                  className="ask"
                  onSubmit={(e) => {
                    e.preventDefault();
                    ask(askText.trim());
                    setAskText("");
                  }}
                >
                  <label className="ask-label" htmlFor="ask-input">Ask the chef about this dish</label>
                  <div className="ask-row">
                    <input
                      id="ask-input"
                      value={askText}
                      onChange={(e) => setAskText(e.target.value)}
                      placeholder="Swaps, sides, planning, nutrition…"
                      maxLength={300}
                      disabled={busy}
                    />
                    <button className="blend" disabled={busy || !askText.trim()}>
                      {asking ? "Answering…" : "Ask"}
                    </button>
                  </div>
                  <div className="suggest">
                    {SUGGESTIONS.map((q) => (
                      <button key={q} type="button" className="trail-step" disabled={busy} onClick={() => ask(q)}>
                        {q}
                      </button>
                    ))}
                  </div>
                </form>
              </section>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

// One follow-up: the question, then Claude's answer rendered by OpenUI. A
// live answer and the finished one share a key, so the same Renderer sees the
// stream end (see the card's Renderer).
function Turn({ turn, onAction }) {
  return (
    <div className={`turn ${turn.live ? "live" : ""}`}>
      <p className="turn-q">{turn.shown}</p>
      <div className="answer-wrap">
        {turn.live && !turn.a ? (
          <p className="answer-wait">The chef is thinking…</p>
        ) : (
          <ThemeProvider mode="light" lightTheme={theme}>
            <Renderer
              response={turn.a}
              library={library}
              isStreaming={turn.live}
              onAction={onAction}
              onError={(errs) => errs.length && console.warn("OpenUI parse errors (answer)", errs)}
            />
          </ThemeProvider>
        )}
      </div>
    </div>
  );
}

// Two foods on one plate: each half tinted in its slot color. It swirls while
// Claude works, the page's one animation.
function Plate({ foods, spinning }) {
  return (
    <div className={`plate ${spinning ? "spinning" : ""}`} aria-hidden>
      <div className="plate-disc" />
      <span className="plate-food plate-food-a">{foods[0] ? emojiFor(foods[0]) : ""}</span>
      <span className="plate-food plate-food-b">{foods[1] ? emojiFor(foods[1]) : ""}</span>
    </div>
  );
}

function Photo({ photo, foods }) {
  const [loaded, setLoaded] = useState(null);
  if (!photo) return null;
  if (photo.status === "missing" || photo.status === "error") {
    return <p className="photo-note">{photo.error}</p>;
  }
  const isLoaded = photo.status === "done" && loaded === photo.url;
  return (
    <figure className={`photo ${isLoaded ? "loaded" : ""}`}>
      {!isLoaded && (
        <div className="photo-wait">
          <Plate foods={foods} spinning />
          <span>Plating the photo…</span>
        </div>
      )}
      {photo.status === "done" && (
        <img src={photo.url} alt={photo.alt} onLoad={() => setLoaded(photo.url)} />
      )}
    </figure>
  );
}

function ErrorBox({ error, needsAuth, onDemo }) {
  return (
    <div className="error" role="alert">
      <p>{error}</p>
      {needsAuth && onDemo && (
        <button className="ghost" onClick={onDemo}>
          Show a demo blend instead
        </button>
      )}
    </div>
  );
}
