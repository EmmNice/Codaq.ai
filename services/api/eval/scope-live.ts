/**
 * Checks matched to the task: an app with a problem it already had (a dead "Book a table" button
 * and a broken image) gets an unrelated request. The task should do what was asked, leave the old
 * problems alone and tell the user about them, without extra repair rounds.
 *   STACK=CodaqDev npx tsx eval/scope-live.ts
 */
import { Harness } from "./harness.js";

const h = new Harness(process.env.STACK ?? "CodaqDev");
const token = () => (h as unknown as { token: string }).token;
let fail = 0;
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 300)}`}`);
  if (!ok) fail++;
};

const APP = {
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);',
  "src/App.jsx": `export default function App() {
  return (
    <main style={{ fontFamily: "sans-serif", padding: 40, maxWidth: 720, margin: "0 auto" }}>
      <h1>Lagos Loaves</h1>
      <p>Fresh bread every morning, baked in our wood-fired oven.</p>
      <img src="https://codaq-missing-image.example/bread.jpg" alt="Bread" width="320" height="200" />
      <button>Book a table</button>
      <footer style={{ marginTop: 40, color: "#666" }}>Lagos Loaves bakery</footer>
    </main>
  );
}
`,
};

async function run(projectId: string, prompt: string): Promise<any> {
  const ws = new WebSocket(`${h.out.WsUrl}?token=${token()}`);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), 900_000);
    ws.onopen = () => ws.send(JSON.stringify({ action: "generate", projectId, model: "auto", prompt, autonomy: "auto" }));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "done" || m.type === "error") {
        clearTimeout(t);
        ws.close();
        resolve(m);
      }
    };
  });
}

await h.setup(10_000_000);
try {
  const pid = await h.createProject("Lagos Loaves", APP);
  const started = Date.now();
  const done = await run(pid, "Change the footer text to '© 2026 Lagos Loaves, Victoria Island'.");
  const seconds = Math.round((Date.now() - started) / 1000);
  const g = (await h.generations(pid)).at(-1);
  const app = (await h.project(pid)).files["src/App.jsx"] ?? "";
  console.log(`  METRICS repairRounds=${g?.checks?.repairRounds} toolCalls=${g?.checks?.toolCalls} charged=$${((g?.chargedMicro ?? 0) / 1e6).toFixed(3)} seconds=${seconds} files=${(g?.files ?? []).length}`);
  console.log("  message:", String(done.message ?? "").replace(/\n/g, " ").slice(0, 400));
  check("the requested change was made", app.includes("© 2026 Lagos Loaves, Victoria Island"));
  check("the old button was left as it was", /<button>Book a table<\/button>/.test(app), app.match(/<button[^>]*>[^<]*<\/button>/)?.[0]);
  check("no repair rounds for problems the app already had", (g?.checks?.repairRounds ?? 0) === 0, g?.checks?.repairRounds);
  check("the user is told about the existing problems", /already had/i.test(String(done.message ?? "")));
  check("the old image was left as it was (mentioned, not replaced)", app.includes("codaq-missing-image.example/bread.jpg"));
  check("no raw <thinking>/<response> tags in the message", !/<\/?(thinking|response)>/.test(String(done.message ?? "")));
} finally {
  await h.teardown();
}
console.log(fail ? `\n${fail} FAILED` : "\nALL PASSED");
process.exit(fail ? 1 : 0);
