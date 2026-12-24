export const siteConfig = {
  name: "Codaq",
  url: process.env.NEXT_PUBLIC_SITE_URL ?? "https://codaq.com",
  description:
    "Describe your idea and Codaq builds a full-stack app with live preview, then deploys it to the cloud in one click.",
  /**
   * Published user apps are served at <app>.<appsDomain>. Defaults to codaq.com subdomains.
   * The platform's own session cookies are host-only (`__Host-` prefix, no Domain attribute),
   * so a user app on a subdomain cannot read or overwrite them. A separate registrable domain
   * for user apps (like vercel.app) is still recommended later for reputation isolation.
   */
  appsDomain: process.env.NEXT_PUBLIC_APPS_DOMAIN ?? "codaq.com",
  docsUrl: "/docs",
} as const;
