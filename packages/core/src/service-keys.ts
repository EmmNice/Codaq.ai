/**
 * Keys and tokens a user can give Codaq for one project (Codaq Cloud → Keys & tokens), so the
 * agent can work in the user's own cloud or database. Stored encrypted in the project's
 * environment variables; the agent sees the names and uses the values from its workspace.
 */
export interface ServiceKeyPreset {
  id: string;
  label: string;
  /** Variables this service needs, in the order to ask for them. */
  vars: { key: string; label: string; placeholder: string }[];
  /** Where the user creates the key. */
  link: string;
  help: string;
}

export const SERVICE_KEY_PRESETS: ServiceKeyPreset[] = [
  {
    id: "railway",
    label: "Railway",
    vars: [{ key: "RAILWAY_TOKEN", label: "Railway token", placeholder: "Account, workspace or project token" }],
    link: "https://railway.com/account/tokens",
    help: "An account or workspace token lets Codaq manage all your Railway projects. A project token (Project settings → Tokens) limits it to one project.",
  },
  {
    id: "database",
    label: "Database URL",
    vars: [{ key: "DATABASE_URL", label: "Connection string", placeholder: "postgresql://user:password@host:port/database" }],
    link: "",
    help: "The public connection string of a hosted database (Railway, Neon, Supabase, Render, PlanetScale, Aiven). Codaq connects to it securely from its workspace.",
  },
  {
    id: "supabase",
    label: "Supabase",
    vars: [
      { key: "SUPABASE_URL", label: "Project URL", placeholder: "https://xxxx.supabase.co" },
      { key: "SUPABASE_SERVICE_ROLE_KEY", label: "Service role key", placeholder: "eyJ…" },
    ],
    link: "https://supabase.com/dashboard/project/_/settings/api",
    help: "Project settings → API. The service role key gives full access to the project, so keep it out of your app's browser code.",
  },
  {
    id: "neon",
    label: "Neon",
    vars: [{ key: "NEON_API_KEY", label: "API key", placeholder: "napi_…" }],
    link: "https://console.neon.tech/app/settings/api-keys",
    help: "Lets Codaq create branches and databases in your Neon account. For one database only, use Database URL instead.",
  },
  {
    id: "vercel",
    label: "Vercel",
    vars: [{ key: "VERCEL_TOKEN", label: "Access token", placeholder: "Vercel access token" }],
    link: "https://vercel.com/account/tokens",
    help: "Account settings → Tokens.",
  },
  {
    id: "netlify",
    label: "Netlify",
    vars: [{ key: "NETLIFY_TOKEN", label: "Personal access token", placeholder: "nfp_…" }],
    link: "https://app.netlify.com/user/applications#personal-access-tokens",
    help: "User settings → Applications → Personal access tokens.",
  },
  {
    id: "render",
    label: "Render",
    vars: [{ key: "RENDER_API_KEY", label: "API key", placeholder: "rnd_…" }],
    link: "https://dashboard.render.com/u/settings#api-keys",
    help: "Account settings → API keys.",
  },
  {
    id: "cloudflare",
    label: "Cloudflare",
    vars: [{ key: "CLOUDFLARE_API_TOKEN", label: "API token", placeholder: "Cloudflare API token" }],
    link: "https://dash.cloudflare.com/profile/api-tokens",
    help: "My profile → API tokens. Give it only the permissions Codaq needs (for example Workers or DNS for one zone).",
  },
];

/** Variable names users may set (UPPER_SNAKE_CASE, not Codaq's own CODAQ_*). */
export function isUserKeyName(key: string): boolean {
  return /^[A-Z_][A-Z0-9_]{0,63}$/.test(key) && !key.startsWith("CODAQ_");
}
