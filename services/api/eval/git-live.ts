/**
 * Live checks for connecting GitHub/GitLab by signing in, on a deployed stage.
 *   STACK=CodaqDev npx tsx eval/git-live.ts
 * The sign-in itself needs a person; this checks everything around it.
 */
import { Harness } from "./harness.js";

const h = new Harness(process.env.STACK ?? "CodaqDev");
const site = process.env.SITE ?? "https://d2yvy815ljuq3n.cloudfront.net";
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 300)}`}`);
  if (!ok) fail.push(name);
};
await h.setup(1_000_000);
try {
  for (const host of ["github", "gitlab"] as const) {
    const s = await h.api("POST", `/integrations/${host}/oauth/start`, { origin: site });
    const url = s.body.url ? new URL(s.body.url) : null;
    check(`${host}: sign-in starts on ${host}.com with Codaq's app and this site's callback`, s.status === 200 && url?.hostname === `${host}.com` && url.searchParams.get("redirect_uri") === `${site}/integrations/${host}/callback` && Boolean(url.searchParams.get("client_id")) && (url.searchParams.get("state") ?? "").length > 20, { status: s.status, url: s.body.url?.slice(0, 160) });
    if (url) {
      const page = await fetch(url, { redirect: "manual" });
      check(`${host}: ${host}.com accepts Codaq's app (asks the person to sign in)`, page.status === 302 || page.status === 200, page.status);
    }
    const evil = await h.api("POST", `/integrations/${host}/oauth/start`, { origin: "https://evil.example" });
    check(`${host}: a sign-in can't be sent back to another website`, evil.status === 400, evil.body);
    const forged = await h.api("POST", `/integrations/${host}/oauth/callback`, { code: "fake-code-123", state: "x".repeat(32) });
    check(`${host}: a forged or reused callback is refused`, forged.status === 400 && forged.body.error === "BAD_STATE", forged.body);
  }
  const gi = await h.api("POST", "/integrations/github/oauth/start", { origin: site, install: true });
  check("github: 'choose repositories' goes to the Codaq.ai app install page", /^https:\/\/github\.com\/apps\/codaq-ai\/installations\/new\?state=/.test(gi.body.url ?? ""), gi.body.url);
  const repos = await h.api("GET", "/import/git/github/repos");
  check("listing repositories needs a connected account", repos.status === 400 && repos.body.error === "NOT_CONNECTED", repos.body);
  const pid = await h.createProject("git push check");
  const push = await h.api("POST", `/projects/${pid}/repo/push`, {});
  check("pushing a project that isn't linked to a repository is refused", push.status === 400 && push.body.error === "NOT_LINKED", push.body);
  const page = await fetch(`${site}/integrations/github/callback`);
  check("the callback page is live on the site", page.status === 200, page.status);
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);
