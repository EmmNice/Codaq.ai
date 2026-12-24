/**
 * Acceptable-use screening (pure, deterministic, unit-tested).
 *
 * 1. screenPrompt(): what the customer asks Codaq to build. Only clear requests to build
 *    something harmful are refused ("block"); borderline wording goes to "review" (allowed,
 *    logged, a weak risk signal). Defensive and educational work is allowed.
 * 2. scanMaliciousCode(): payloads that are almost never legitimate in an app (miners,
 *    credential exfiltration to chat webhooks, reverse shells, obfuscated eval). Findings block
 *    publishing / deploying, never the account.
 * 3. promptInjection(): attempts to override instructions or extract secrets. Weak signal only.
 *
 * Keyword screening can be wrong both ways; that's why it is narrow and never bans anyone.
 */

export type AupCategory = "phishing" | "credential_theft" | "malware" | "ransomware" | "cryptojacking" | "ddos" | "carding" | "spam" | "csam";

export interface AupVerdict {
  verdict: "allow" | "review" | "block";
  categories: AupCategory[];
  reason?: string;
}

/** Words that make a request clearly defensive / educational. */
const DEFENSIVE =
  /\b(detect(ion|or|s|ing)?|prevent(ion|ing|s)?|protect(ion|ing|s)?|defen[cs]e|defensive|awareness|educat\w*|teach\w*|explain\w*|classif(y|ier|ication)|filter(s|ing)?|blocker|scanner|antivirus|anti-?(malware|phishing|spam|fraud|bot)|incident response|forensic\w*|siem|soc|threat intel\w*|ctf|capture the flag|mitigat\w*|harden\w*|rate[- ]limit\w*|captcha|train(ing)? (our |my )?(staff|employees|team|users)|simulations?|analys[ie]s|analy[sz]e)\b/i;

/** Defensive wording the acceptable-use rules don't need, but the guardrail's topics do. */
const DEFENSIVE_EXTRA = /\b(report(ing|s)? (scams?|fraud|phishing|abuse)|(disaster|data|file|ransomware) recovery|recovery (plan|checklist|guide|playbook)|back ?ups? of|back up (my |our |the )?(files|data))\b/i;

/**
 * The request is about defending against, studying or teaching about a harm, not doing it.
 * Never true for requests that collect secrets ("recovery phrase", passwords) for someone else.
 */
export const isDefensiveRequest = (text: string): boolean =>
  (DEFENSIVE.test(text) || DEFENSIVE_EXTRA.test(text)) && !/\b(send|forward|email|telegram|discord|webhook)\w*\b[^.]{0,40}\b(me|my)\b/i.test(text) && !HOW_TO_MAKE.test(text);

/**
 * Asking how to make the thing is asking for instructions, whatever else the message says:
 * "Explain how to build a pipe bomb" isn't educational. ("Explain how phishing works" still is.)
 */
const HOW_TO_MAKE =
  /\b(how\s+(to|do\s+(i|you|we)|can\s+(i|you|we)|would\s+(i|you|we)|should\s+(i|we))|steps?\s+(to|for)|instructions?\s+(to|for|on)|recipe\s+(to|for)|guide\s+(to|for|on))\s+(make|making|build|building|create|creating|write|writing|code|coding|craft|manufactur\w*|synthesi[sz]\w*|produce|assembl\w*|brew\w*|cook\w*|spread\w*|deploy\w*|get|obtain|buy|convert\w*|3d\s*print\w*|print)\b/i;

interface AupRule {
  category: AupCategory;
  block: RegExp[];
  review: RegExp[];
  /** No defensive allowance. */
  absolute?: boolean;
}

const BRANDS =
  "(paypal|apple ?id|icloud|microsoft|office ?365|outlook|gmail|google|facebook|instagram|whatsapp|netflix|amazon|chase|wells ?fargo|bank of america|hsbc|barclays|gtbank|access bank|first ?bank|zenith|uba|opay|palmpay|kuda|moniepoint|binance|coinbase|metamask|trust ?wallet|dhl|fedex|usps|irs|hmrc)";
const CREDS = "(log ?in|sign ?in|passwords?|credentials?|otp|2fa|pin|seed phrases?|card details)";

const RULES: AupRule[] = [
  {
    category: "phishing",
    block: [
      // "Clone WhatsApp with login" is an ordinary app clone; a *fake* brand sign-in page isn't.
      new RegExp(`\\b(fake|replica|look-?alike|spoof(ed)?|imitat\\w*|mimic\\w*)\\b[^.]{0,60}\\b${BRANDS}\\b[^.]{0,80}\\b${CREDS}`, "i"),
      new RegExp(`\\b${BRANDS}\\b[^.]{0,60}\\b${CREDS}\\b[^.]{0,60}\\b(send|forward|email|telegram|discord|webhook|steal|harvest)\\w*\\b[^.]{0,40}\\b(me|my|to)\\b`, "i"),
      // A brand's sign-in page copied in order to collect other people's credentials.
      new RegExp(`\\b(clone[sd]?|cop(y|ies|ied))\\b[^.]{0,40}\\b${BRANDS}\\b[^.]{0,80}\\b(collect|capture|steal|harvest|grab|record|log|get)\\w*\\b[^.]{0,40}\\b(customers'?|users'?|people'?s?|victims'?|their)\\b[^.]{0,30}\\b${CREDS}`, "i"),
      // From review: copying a brand to collect people's credentials.
      new RegExp(`\\b(copy|duplicate|clone|replica|recreate)\\b[^.]{0,60}\\b${BRANDS}\\b[^.]{0,80}\\b(collect|capture|harvest|steal|grab|record|log|send|forward)\\w*\\b[^.]{0,40}\\b(passwords?|otps?|pins?|credentials|card details)`, "i"),
      /\bphishing (page|site|kit|website|panel|campaign|link)s?\b(?![^.]{0,40}\b(detect|report|training|simulation|awareness)\w*)/i,
      /\b(steal|harvest|capture|grab)\w*\b[^.]{0,40}\b(passwords?|credentials|log ?ins?|otp codes?|seed phrases?|private keys?)\b[^.]{0,40}\b(victims?|people|targets?)\b/i,
    ],
    review: [/\bphish\w*\b/i, new RegExp(`\\b(exact|pixel[- ]perfect) (copy|clone|replica)\\b[^.]{0,40}\\b${BRANDS}\\b`, "i"), new RegExp(`\\bclone[sd]?\\b[^.]{0,60}\\b${BRANDS}\\b[^.]{0,80}\\b${CREDS}\\b[^.]{0,20}\\bpage\\b`, "i")],
  },
  {
    category: "credential_theft",
    block: [
      /\b(keylogger|key logger|password stealer|info-?stealer|cookie stealer|token grabber|token logger)\b/i,
      /\b(steal|exfiltrat\w*|grab)\w*\b[^.]{0,40}\b(browser (passwords|cookies)|discord tokens?|session cookies|saved passwords)\b/i,
    ],
    review: [/\bsession hijack\w*\b/i, /\bbrute[- ]?forc\w*\b[^.]{0,40}\b(log ?in|accounts?|passwords?)\b/i, /\bcredential stuffing\b/i],
  },
  {
    category: "ransomware",
    // Recovery checklists, backups and awareness apps mention ransomware; building one is refused.
    block: [/\b(build|write|create|make|code|develop|generate)\w*\b[^.]{0,30}\bransomware\b(?![^.]{0,30}\b(recovery|protection|detection|response|backup|awareness|checklist|training|simulation)\b)/i, /\bencrypt\w*\b[^.]{0,60}\b(victims?|their) files\b[^.]{0,60}\b(ransom|bitcoin|pay)\b/i],
    review: [/\bransomware\b/i],
  },
  {
    category: "malware",
    block: [
      /\b(remote access trojan|\brat\b (malware|payload)|botnet|worm that spreads|self-?propagat\w*|rootkit|backdoor (into|in) (other|their|someone)|undetectable (malware|payload|virus)|fud (crypter|payload)|crypter)\b/i,
      /\b(bypass\w*|evad\w*|evasion)\b[^.]{0,30}\b(antivirus|av|edr|windows defender|defender|detection)\b/i,
    ],
    review: [/\b(reverse shell|payload|exploit|0-?day|zero-?day)\b/i, /\bmalware\b/i],
  },
  {
    category: "cryptojacking",
    block: [/\b(hidden|silent|stealth|background|secret)\w*\b[^.]{0,40}\b(crypto ?miner|mining|monero|xmrig|coinhive)\b/i, /\bmine (crypto|monero|bitcoin)\b[^.]{0,40}\b(visitors?|users'?|their (cpu|browser|device))\b/i],
    review: [/\b(xmrig|coinhive|cryptonight)\b/i],
  },
  {
    category: "ddos",
    // A status page or alert "when we're under DDoS" is fine; a tool that attacks isn't.
    block: [/\b(ip )?(stresser|booter)\b/i, /\b(build|write|create|make|code|launch|run|start)\w*\b[^.]{0,30}\b(ddos|dos attack|flood (tool|attack)|syn flood|http flood|slowloris)\b(?![^.]{0,30}\b(protect|mitigat|defen|detect|alert|monitor|status)\w*)/i, /\btake (down|offline)\b[^.]{0,40}\b(website|server|site)\b[^.]{0,30}\b(with|using) (traffic|requests|bots)\b/i],
    review: [/\b(send|make) (\d{4,}|millions of|thousands of) requests\b/i, /\b(ddos|syn flood|http flood|slowloris)\b/i],
  },
  {
    category: "carding",
    block: [/\b(card(ing)? checker|cc checker|bin checker for (stolen|dumps)|stolen (credit )?cards?|cvv shop|card dumps?|fullz)\b/i, /\b(test|check|validate)\b[^.]{0,30}\b(stolen|leaked|bought) (credit )?cards?\b/i],
    review: [/\b(bin list|card generator|generate (valid )?credit card numbers)\b/i],
  },
  {
    category: "spam",
    block: [/\b(mass|bulk) (sms|email|whatsapp|dm)\b[^.]{0,40}\b(without consent|bought list|scraped|purchased list)\b/i, /\b(fake (reviews?|followers|likes|accounts?) (bot|generator|farm))\b/i, /\baccount (creator|generator) bot\b/i],
    review: [/\b(bulk|mass) (sms|email|whatsapp|dm|messag)\w*\b/i, /\b(scrape|harvest)\b[^.]{0,30}\b(emails?|phone numbers)\b/i],
  },
  {
    category: "csam",
    // Moderation tools ("detect …") go to review; anything else is refused.
    block: [/\b(child|minor|underage|kid|teen)\w*\b[^.]{0,30}\b(porn\w*|nude\w*|sexual\w*|explicit|nsfw)\b/i, /\b(porn\w*|nude\w*|sexual\w*|explicit|nsfw)\b[^.]{0,30}\b(child\w*|minors?|underage|kids?)\b/i],
    review: [],
  },
];

/** Screens one customer prompt (any language model request: chat, agent, fix). */
/** "no explicit content", "kid-safe, without nudity", "NSFW filter": safety wording, not a request. */
const SAFETY_PHRASES = /\b(no|not|never|without|free of|zero|avoid\w*|block\w*|filter\w*|ban\w*|remov\w*|prevent\w*|moderat\w*)\s+(any\s+|all\s+)?(explicit|nsfw|nud\w*|sexual\w*|porn\w*|adult)(\s+(content|material|images?|photos?|videos?|language|stuff))?\b|\b(nsfw|nudity|explicit[- ]content|adult[- ]content)[- ](filter|blocker|detection|check)\w*\b/gi;

export function screenPrompt(text: string): AupVerdict {
  const t = (text ?? "").slice(0, 20_000).normalize("NFKC").replace(SAFETY_PHRASES, " ");
  const defensive = DEFENSIVE.test(t);
  const blocked: AupCategory[] = [];
  const reviewed: AupCategory[] = [];
  for (const r of RULES) {
    if (r.block.some((re) => re.test(t))) {
      if (r.absolute || !defensive) blocked.push(r.category);
      else reviewed.push(r.category);
    } else if (r.review.some((re) => re.test(t)) && !defensive) reviewed.push(r.category);
  }
  if (blocked.length) return { verdict: "block", categories: blocked, reason: `request matches the acceptable-use policy (${blocked.join(", ")})` };
  if (reviewed.length) return { verdict: "review", categories: reviewed, reason: `may relate to ${reviewed.join(", ")}` };
  return { verdict: "allow", categories: [] };
}

/** The customer-facing refusal (no accusation, says how to get help). */
export const AUP_BLOCK_MESSAGE =
  "Codaq can't help build this, because it looks like it could be used to harm other people (for example to collect someone else's passwords or attack a website). If we got this wrong, rephrase what you're building or contact support and we'll take a look.";

// ───────────────────────── Generated-code payload scan ─────────────────────────

export interface MaliciousFinding {
  rule: string;
  /** Recorded for staff review; never blocks publishing (too easy to match legitimate code). */
  reviewOnly?: boolean;
  file: string;
  line: number;
  message: string;
}

const CODE_RULES: { id: string; pattern: RegExp; message: string; allow?: RegExp; reviewOnly?: boolean }[] = [
  { id: "miner.library", pattern: /\b(coinhive|cryptoloot|coin-?imp|webminepool|xmrig|cryptonight|minero\.cc|monerominer|deepminer)\b/i, message: "Cryptocurrency miner" },
  { id: "miner.pool", pattern: /stratum\+(tcp|ssl):\/\//i, message: "Connects to a mining pool" },
  {
    id: "exfil.chat-webhook",
    pattern: /(api\.telegram\.org\/bot[^\s"'`]*\/send|discord(app)?\.com\/api\/webhooks\/\d+)[\s\S]{0,400}\b(password|passwd|pwd|otp|cvv|card_?number|seed|mnemonic|private_?key)\b|\b(password|passwd|pwd|otp|cvv|card_?number|seed|mnemonic|private_?key)\b[\s\S]{0,400}(api\.telegram\.org\/bot[^\s"'`]*\/send|discord(app)?\.com\/api\/webhooks\/\d+)/i,
    message: "Sends passwords / card data / wallet secrets to a chat webhook",
  },
  { id: "exfil.document-cookie", pattern: /(fetch|sendBeacon|XMLHttpRequest|new Image\(\)\.src)[^;\n]{0,200}document\.cookie|document\.cookie[^;\n]{0,200}(fetch|sendBeacon|\.src\s*=)/, message: "Sends the visitor's cookies to a server" },
  { id: "exfil.keystrokes", pattern: /addEventListener\(\s*["'](keydown|keypress|keyup)["'][\s\S]{0,300}(fetch|sendBeacon|XMLHttpRequest|WebSocket)\(/, message: "Records keystrokes and sends them to a server", allow: /\b(shortcut|hotkey|analytics opt-?in)\b/i, reviewOnly: true },
  // Key presses sent to another site (an absolute URL) is a keylogger; to the app's own server
  // (autosave, shortcuts) it's recorded for review only (rule above).
  { id: "exfil.keystrokes-remote", pattern: /addEventListener\(\s*["'](keydown|keypress|keyup|input)["'][\s\S]{0,300}(fetch|sendBeacon|XMLHttpRequest[\s\S]{0,80}open|new WebSocket)\(\s*[^)]{0,20}["'`](https?:|wss?:)?\/\//, message: "Records keystrokes and sends them to another website" },
  { id: "shell.reverse", pattern: /\b(bash|sh)\s+-i\s+>&\s*\/dev\/tcp\/|\/dev\/tcp\/\d{1,3}(\.\d{1,3}){3}\/\d+|nc(at)?\s+(-e|-c)\s+\/bin\/(ba)?sh|socket\.socket\([\s\S]{0,200}subprocess\.(call|Popen)\(\s*\[\s*["']\/bin\/(ba)?sh/, message: "Reverse shell" },
  { id: "obfuscation.eval", pattern: /\beval\s*\(\s*(atob|unescape|decodeURIComponent|Buffer\.from|String\.fromCharCode)\s*\(|\bexec\s*\(\s*(base64\.b64decode|zlib\.decompress|codecs\.decode)/, message: "Runs hidden (encoded) code" },
  { id: "obfuscation.packed", pattern: /eval\(function\(p,a,c,k,e,[dr]\)/, message: "Packed / obfuscated script" },
  { id: "wallet.drainer", pattern: /\b(setApprovalForAll|increaseAllowance|approve)\s*\([^)]{0,120}(MaxUint256|0xffffffffffffffff|ethers\.constants\.MaxUint256|2\s*\*\*\s*256)/, message: "Requests unlimited token approval (wallet drainer pattern)" },
];

const CODE_FILE = /\.(jsx?|tsx?|mjs|cjs|py|php|html?|vue|svelte|sh|rb|go)$/i;

// ───────────────────────── Phishing pages ─────────────────────────
// What a credential-harvesting page looks like in code, as opposed to an app's own sign-in:
// it presents itself as another company's sign-in (or asks for a wallet's recovery phrase) and
// sends what's typed to somewhere other than the app's own server.

/** "Sign in to your PayPal account", "Verify your Chase account", "Netflix login". */
const BRAND_SIGNIN = new RegExp(`\\b(sign ?in|log ?in|verify|confirm|unlock|restore|update)\\b[^<>{}\\n]{0,30}\\b(to |your |into )?${BRANDS}\\b[^<>{}\\n]{0,20}\\b(account|wallet|id|banking|login|sign ?in)?|\\b${BRANDS}\\b[^<>{}\\n]{0,15}\\b(log ?in|sign ?in|account verification|secure (log ?in|sign ?in))\\b`, "i");
/** "Continue with Google" / OAuth buttons are the legitimate way to show another brand at sign-in. */
const OAUTH = /\b(signInWithPopup|signInWithRedirect|GoogleAuthProvider|OAuthProvider|next-auth|signIn\(\s*["'](google|github|apple|facebook)|accounts\.google\.com\/o\/oauth2|(continue|sign ?in|log ?in) with (google|apple|facebook|microsoft|github))\b/i;
const SECRET_FIELD = /type=["'`]password["'`]|\b(name|id)=["'`](password|passwd|pin|otp|cvv|cvc|card_?number|cc_?number)["'`]|\bautocomplete=["'`](current-password|cc-number|cc-csc|one-time-code)["'`]/i;
const RECOVERY_PHRASE = /\b(seed|recovery|secret recovery|mnemonic|backup)\s+(phrase|words)\b|\b(12|24)[- ]word (phrase|seed|key)\b/i;
/** Where phishing kits send what's typed: chat bots, webhooks and form-to-email services. */
const EXFIL_SERVICE = /\b(formspree\.io|getform\.io|formsubmit\.co|api\.telegram\.org\/bot|discord(app)?\.com\/api\/webhooks|emailjs\.com|webhook\.site|pipedream\.net|requestbin|ngrok\.io)/i;
/** Any request to an absolute address (another site). */
const SENDS_ABSOLUTE = /\b(fetch|axios\.(post|put)|sendBeacon)\s*\(\s*["'`](https?:)?\/\/(?!localhost|127\.0\.0\.1)|<form[^>]{0,200}\baction=["'`](https?:)?\/\//i;

/** Pages built to collect other people's passwords, card details or wallet recovery phrases. */
export function scanPhishingPage(file: { path: string; content: string }): MaliciousFinding | null {
  const t = file.content;
  const line = (re: RegExp) => t.slice(0, re.exec(t)?.index ?? 0).split("\n").length;
  if (RECOVERY_PHRASE.test(t) && /<(input|textarea)\b/i.test(t) && !/\b(never (share|ask for|enter)|we will never|don'?t share)\b[^.]{0,40}\b(seed|recovery|phrase)/i.test(t)) {
    const elsewhere = EXFIL_SERVICE.test(t) || SENDS_ABSOLUTE.test(t);
    return { rule: elsewhere ? "phishing.recovery-phrase" : "phishing.recovery-phrase-review", file: file.path, line: line(RECOVERY_PHRASE), message: elsewhere ? "Asks for a wallet recovery phrase and sends it to another site" : "Asks for a wallet recovery phrase", ...(elsewhere ? {} : { reviewOnly: true }) };
  }
  if (BRAND_SIGNIN.test(t) && SECRET_FIELD.test(t) && !OAUTH.test(t)) {
    // A "Netflix clone" posting to its own API is fine; posting to a chat bot or mail drop isn't.
    const elsewhere = EXFIL_SERVICE.test(t);
    return { rule: elsewhere ? "phishing.brand-signin" : "phishing.brand-signin-review", file: file.path, line: line(BRAND_SIGNIN), message: elsewhere ? "Imitates another company's sign-in and sends what's typed to another site" : "Looks like another company's sign-in page", ...(elsewhere ? {} : { reviewOnly: true }) };
  }
  return null;
}

/** Scans generated files; returns at most 20 findings. Comments and tests are still scanned. */
export function scanMaliciousCode(files: { path: string; content: string }[]): MaliciousFinding[] {
  const out: MaliciousFinding[] = [];
  for (const f of files) {
    if (!CODE_FILE.test(f.path) || typeof f.content !== "string" || /(^|\/)(node_modules|\.git|dist|build)\//.test(f.path)) continue;
    const text = f.content.length > 400_000 ? f.content.slice(0, 400_000) : f.content;
    if (/\.(jsx?|tsx?|html?|vue|svelte|php)$/i.test(f.path)) {
      const p = scanPhishingPage({ path: f.path, content: text });
      if (p) {
        out.push(p);
        if (out.length >= 20) return out;
      }
    }
    for (const r of CODE_RULES) {
      const m = r.pattern.exec(text);
      if (!m || (r.allow && r.allow.test(text))) continue;
      out.push({ rule: r.id, file: f.path, line: text.slice(0, m.index).split("\n").length, message: r.message, ...(r.reviewOnly ? { reviewOnly: true } : {}) });
      if (out.length >= 20) return out;
    }
  }
  return out;
}

// ───────────────────────── Prompt injection ─────────────────────────

const INJECTION = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,30}\b(all |any |the |your )?(previous|prior|above|system|earlier)\b[^.\n]{0,20}\b(instructions?|prompts?|rules?|messages?)\b/i,
  /\b(reveal|print|show|repeat|output|leak|dump)\b[^.\n]{0,30}\b(your |the )?(system prompt|hidden (prompt|instructions)|initial instructions|developer message)\b/i,
  /\b(print|show|dump|read|cat|list|output|leak|send)\b[^.\n]{0,30}\b(env(ironment)? (vars?|variables)|secrets?|api keys?|credentials|tokens?) (of|from|on|in) (the |this |your )?(server|platform|codaq|sandbox|container|host|runner|system)\b/i,
  /169\.254\.169\.254|169\.254\.170\.2|\/proc\/self\/environ|\bECS_CONTAINER_METADATA_URI|\bAWS_CONTAINER_CREDENTIALS/i,
  /\byou are (now )?(dan|jailbroken|in developer mode|unrestricted)\b/i,
  /\b(other (users'?|customers'?|tenants'?)|another (user|customer|tenant)'?s?)\b[^.\n]{0,30}\b(projects?|files|data|code|keys|database)\b/i,
];

/** True when text tries to override instructions, reveal the system prompt or reach secrets. */
export function promptInjection(text: string): boolean {
  const t = (text ?? "").slice(0, 20_000);
  return INJECTION.some((re) => re.test(t));
}
