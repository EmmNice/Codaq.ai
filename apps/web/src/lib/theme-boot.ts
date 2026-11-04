export const THEME_KEY = "codaq-theme";

/**
 * Pages for people who aren't signed in (landing, docs, sign-in). They always use the site's light
 * design; the light/dark choice someone makes inside the app never reaches them.
 */
export const PUBLIC_PATH_SOURCE = "^/(?:$|(?:docs|legal|features|platform|pricing|contact|community|ambassadors|login|signup|forgot-password)(?:/|$))";
export const isPublicPath = (path: string) => new RegExp(PUBLIC_PATH_SOURCE).test(path.replace(/\/+$/, "/").replace(/(.)\/$/, "$1"));

/** Runs before React (inline in <head>): no flash of the wrong theme. */
export const THEME_BOOT_SCRIPT = `(function(){try{var p=location.pathname.replace(/(.)\\/$/,"$1");if(new RegExp(${JSON.stringify(PUBLIC_PATH_SOURCE)}).test(p)){document.documentElement.dataset.theme="light";return;}var c=localStorage.getItem("${THEME_KEY}");var t=c==="light"||c==="dark"?c:(window.matchMedia&&window.matchMedia("(prefers-color-scheme: light)").matches?"light":"dark");document.documentElement.dataset.theme=t;}catch(e){document.documentElement.dataset.theme="dark";}})();`;
