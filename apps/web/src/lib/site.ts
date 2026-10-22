export const siteConfig = {
  name: "Codaq",
  url: process.env.NEXT_PUBLIC_SITE_URL ?? "https://codaq.ai",
  description:
    "Describe your idea and Codaq builds a full-stack app with live preview, then deploys it to the cloud in one click.",
  /**
   * User-published apps are served from a SEPARATE registrable domain (like github.io /
   * vercel.app / replit.app). Hosting untrusted user apps on *.codaq.ai would make them
   * same-site with the platform — enabling cookie tossing and risking the main domain
   * being flagged by Safe Browsing if someone publishes a phishing page.
   */
  appsDomain: process.env.NEXT_PUBLIC_APPS_DOMAIN ?? "codaq.app",
  docsUrl: "/docs",
  githubUrl: "https://github.com/EmmNice/Codaq.ai",
} as const;
