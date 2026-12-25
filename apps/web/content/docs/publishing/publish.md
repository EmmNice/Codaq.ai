Publishing puts your web app on a public HTTPS address hosted by Codaq. Anyone with the link can open it.

## Publish an app

1. In the project, choose **Publish** in the top bar.
2. On the **Publishing** tab, choose **Publish**.

Codaq builds the app the same way the preview does, so what you saw is what goes live. Before publishing it:

- checks the build succeeds and that there's a web entry (`src/main.jsx`, `src/App.jsx` or `index.html`);
- runs the security scan and refuses to publish if it finds a serious problem such as a leaked key;
- opens the app in a headless browser (when that check is available) and refuses to publish a blank page ("The app renders a blank page in the browser, so it wasn't published") or one that throws an error when it loads.

When it's done you get the address. It stays the same each time you publish that project: the project's name plus a short code, for example `…/salon-bookings-3f2a1b/`.

## Update it

Make changes, then choose **Publish update** (or **Republish**). The new version replaces the old one at the same address.

## What can be published

Codaq hosting serves the front-end only, as a single page. Backends (`server/`, Python, Go and so on) aren't hosted on Codaq; deploy them to Railway or Vercel, see [Deploying](/docs/publishing/deploy). Environment variables aren't available to published apps.

## Limits

- Free accounts can have **3** published apps at once ("Free accounts can publish up to 3 apps. Upgrade to publish more."). Other plans have no limit.
- Up to 20 publishes per hour per account.
- The usual [project limits](/docs/building/projects-and-editor#projects) apply.

On a paid plan you can connect your own domain to a Codaq-hosted app in **Codaq Cloud → Domains**: publish the app, enter the domain, then add the two records Codaq shows you at your DNS provider: a CNAME that points the domain at Codaq, and a TXT record that proves the domain is yours. The certificate is set up automatically. Root domains (example.com) need a DNS provider that supports ALIAS, ANAME or CNAME flattening.

## The "Made with Codaq" badge

Apps published or deployed on Free show a small "Made with Codaq" badge. On paid plans (and on Pay as you go) you can hide it in the project's settings; publish again for it to disappear. If you move back to Free, the badge returns the next time you publish.

## Taking an app offline

Deleting the project takes its app offline. Closing your account takes all your apps offline at once. Published apps are served from a separate domain and storage from the Codaq platform, so they can't reach your account.
