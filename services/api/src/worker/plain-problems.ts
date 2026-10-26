/**
 * The browser check's failures are written as repair instructions for the agent ("console error:
 * Failed to load resource: net::ERR_NAME_NOT_RESOLVED"). When the builder is told about problems
 * their app already had, they get plain words instead, one per kind, most visible first.
 */
const KINDS: [RegExp, string][] = [
  [/renders nothing|blank page/i, "the page shows nothing"],
  [/buttons do nothing/i, "buttons that do nothing when clicked"],
  [/image\(s\) failed to load|images? .*(didn'?t|failed to) load/i, "images that don't load"],
  [/overflows horizontally/i, "a layout wider than the screen"],
  [/drawn on top of each other/i, "parts of the page drawn on top of each other"],
  [/empty band/i, "a large empty gap on the page"],
  [/runtime error/i, "an error on the page"],
  [/console error/i, "errors in the page's background requests"],
];

export function plainProblems(failures: string[]): string[] {
  const hit = new Set<string>();
  for (const f of failures) {
    const k = KINDS.find(([re]) => re.test(f));
    hit.add(k ? k[1] : "a problem on the page");
  }
  // A missing image also shows up as a failed request; mention the image only.
  if (hit.has("images that don't load")) hit.delete("errors in the page's background requests");
  const order = [...KINDS.map(([, t]) => t), "a problem on the page"];
  return [...hit].sort((a, b) => order.indexOf(a) - order.indexOf(b));
}
