## Stock photos

The agent can search Codaq's curated photo library for heroes, product shots, galleries, team photos, backgrounds and more, and use them in your app. Searching is free.

## Generated images

The agent can create an image from a description (for example a custom illustration), up to **6 per task**, in three qualities:

- **Quick**: fast and cheapest, fine for photos inside an app.
- **Pro**: richer detail, for marketing visuals.
- **Premium**: the best quality, for posters, ads and artwork you'll print or post.

Each image is charged from your credit (see [rates](/docs/billing/credits-and-usage#workspace-runs-images-and-databases)) and counts toward the task's budget; when the budget can't cover another you'll see "Not enough task budget left for another image." Images with logos or text in them aren't generated this way, because image models draw text badly.

## Editing images

The agent can also edit images it made or that you attached (up to 8 edits per task):

- **Remove the background**: a clean cut-out, for example a product on a coloured background.
- **Swap an object**: "replace the coffee cup with an iced latte".
- **Sharpen and enlarge**: 4× larger and crisper, for print or a large hero.

## Graphic design

Ask for a poster, flyer, social media post or story, banner, ad, YouTube thumbnail, business card, invitation or menu, for example "make an Instagram post for our weekend sale, 20% off, ends Sunday". The agent designs it at the exact size for that format, with real text on top of the artwork, so names, prices and dates are always spelled right. It looks at the result and fixes anything that's off before it finishes.

The finished design appears under the reply with a **PNG** download button (on the phone app, tap it to open it full size, or share it). Its source is saved in your project as `designs/<name>.html`, so you can ask for changes later ("make the headline bigger", "try a dark version").

Designing is free: you pay only for the images used in it (for example one Premium image for the background) and the AI's normal usage.

## Logos

Ask for a logo ("design a logo for my bakery") and the agent's logo kit draws one as SVG, reviews the rendered result and refines it. It writes `src/brand/logo.svg`, a dark version, an app icon and `public/favicon.svg`, and links the icon in `index.html`. It needs at least $0.30 left in the task budget.
