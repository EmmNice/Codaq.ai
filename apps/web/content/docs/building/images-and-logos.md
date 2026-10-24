## Stock photos

The agent can search Codaq's curated photo library for heroes, product shots, galleries, team photos, backgrounds and more, and use them in your app. Searching is free.

## Generated images

The agent can create an image from a description (for example a custom illustration), up to **6 per task**. Each image is charged from your credit (see [rates](/docs/billing/credits-and-usage#workspace-runs-images-and-databases)) and counts toward the task's budget; when the budget can't cover another you'll see "Not enough task budget left for another image." Images with logos or text in them aren't generated this way, because image models draw text badly.

## Logos

Ask for a logo ("design a logo for my bakery") and the agent's logo kit draws one as SVG, reviews the rendered result and refines it. It writes `src/brand/logo.svg`, a dark version, an app icon and `public/favicon.svg`, and links the icon in `index.html`. It needs at least $0.30 left in the task budget.
