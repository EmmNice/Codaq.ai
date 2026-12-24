// The app's server. Add routes below; keep business logic in server/lib or server/<feature>/.
import { createApp } from "./lib/http.js";
import { migrate } from "./db/migrate.js";

const app = createApp();

app.get("/api/health", async () => ({ ok: true }));

await migrate();
await app.listen();
console.log(`Server listening on ${process.env.PORT ?? 8080}`);
