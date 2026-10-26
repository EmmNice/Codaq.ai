/**
 * Every Amazon Polly voice built with its most human-sounding engines (checked with
 * DescribeVoices and a test synthesis, 26 Oct 2026): "generative" (Polly's most natural voices,
 * $30 per million characters) and "long-form" (built for narration, $100 per million). The first
 * engine listed is used, then the next. The older neural and standard voices are not offered:
 * they sound noticeably less human.
 */
export const VIDEO_VOICES = {
  hannah: { polly: "Hannah", lang: "de-AT", gender: "F", engines: ["generative"] },
  sabrina: { polly: "Sabrina", lang: "de-CH", gender: "F", engines: ["generative"] },
  daniel: { polly: "Daniel", lang: "de-DE", gender: "M", engines: ["generative"] },
  lennart: { polly: "Lennart", lang: "de-DE", gender: "M", engines: ["generative"] },
  tina: { polly: "Tina", lang: "de-DE", gender: "F", engines: ["generative"] },
  vicki: { polly: "Vicki", lang: "de-DE", gender: "F", engines: ["generative"] },
  curtis: { polly: "Curtis", lang: "en-AU", gender: "M", engines: ["generative"] },
  olivia: { polly: "Olivia", lang: "en-AU", gender: "F", engines: ["generative"] },
  russell: { polly: "Russell", lang: "en-AU", gender: "M", engines: ["generative"] },
  amy: { polly: "Amy", lang: "en-GB", gender: "F", engines: ["generative"] },
  brian: { polly: "Brian", lang: "en-GB", gender: "M", engines: ["generative"] },
  niamh: { polly: "Niamh", lang: "en-IE", gender: "F", engines: ["generative"] },
  arjun: { polly: "Arjun", lang: "en-IN", gender: "M", engines: ["generative"] },
  kajal: { polly: "Kajal", lang: "en-IN", gender: "F", engines: ["generative"] },
  kiara: { polly: "Kiara", lang: "en-IN", gender: "F", engines: ["generative"] },
  aria: { polly: "Aria", lang: "en-NZ", gender: "F", engines: ["generative"] },
  jasmine: { polly: "Jasmine", lang: "en-SG", gender: "F", engines: ["generative"] },
  danielle: { polly: "Danielle", lang: "en-US", gender: "F", engines: ["generative", "long-form"] },
  gregory: { polly: "Gregory", lang: "en-US", gender: "M", engines: ["long-form"] },
  joanna: { polly: "Joanna", lang: "en-US", gender: "F", engines: ["generative"] },
  kenneth: { polly: "Kenneth", lang: "en-US", gender: "M", engines: ["generative"] },
  matthew: { polly: "Matthew", lang: "en-US", gender: "M", engines: ["generative"] },
  nate: { polly: "Nate", lang: "en-US", gender: "M", engines: ["generative"] },
  patrick: { polly: "Patrick", lang: "en-US", gender: "M", engines: ["long-form"] },
  ruth: { polly: "Ruth", lang: "en-US", gender: "F", engines: ["generative", "long-form"] },
  salli: { polly: "Salli", lang: "en-US", gender: "F", engines: ["generative"] },
  stephen: { polly: "Stephen", lang: "en-US", gender: "M", engines: ["generative"] },
  tiffany: { polly: "Tiffany", lang: "en-US", gender: "F", engines: ["generative"] },
  ayanda: { polly: "Ayanda", lang: "en-ZA", gender: "F", engines: ["generative"] },
  alba: { polly: "Alba", lang: "es-ES", gender: "F", engines: ["long-form"] },
  lucia: { polly: "Lucia", lang: "es-ES", gender: "F", engines: ["generative"] },
  raul: { polly: "Raul", lang: "es-ES", gender: "M", engines: ["long-form"] },
  sergio: { polly: "Sergio", lang: "es-ES", gender: "M", engines: ["generative"] },
  andres: { polly: "Andres", lang: "es-MX", gender: "M", engines: ["generative"] },
  mia: { polly: "Mia", lang: "es-MX", gender: "F", engines: ["generative"] },
  carlos: { polly: "Carlos", lang: "es-US", gender: "M", engines: ["generative"] },
  lupe: { polly: "Lupe", lang: "es-US", gender: "F", engines: ["generative"] },
  pedro: { polly: "Pedro", lang: "es-US", gender: "M", engines: ["generative"] },
  suvi: { polly: "Suvi", lang: "fi-FI", gender: "F", engines: ["generative"] },
  isabelle: { polly: "Isabelle", lang: "fr-BE", gender: "F", engines: ["generative"] },
  gabrielle: { polly: "Gabrielle", lang: "fr-CA", gender: "F", engines: ["generative"] },
  liam: { polly: "Liam", lang: "fr-CA", gender: "M", engines: ["generative"] },
  ambre: { polly: "Ambre", lang: "fr-FR", gender: "F", engines: ["generative"] },
  celine: { polly: "Celine", lang: "fr-FR", gender: "F", engines: ["generative"] },
  florian: { polly: "Florian", lang: "fr-FR", gender: "M", engines: ["generative"] },
  lea: { polly: "Lea", lang: "fr-FR", gender: "F", engines: ["generative"] },
  remi: { polly: "Remi", lang: "fr-FR", gender: "M", engines: ["generative"] },
  beatrice: { polly: "Beatrice", lang: "it-IT", gender: "F", engines: ["generative"] },
  bianca: { polly: "Bianca", lang: "it-IT", gender: "F", engines: ["generative"] },
  lorenzo: { polly: "Lorenzo", lang: "it-IT", gender: "M", engines: ["generative"] },
  hyunduk: { polly: "Hyunduk", lang: "ko-KR", gender: "M", engines: ["generative"] },
  seoyeon: { polly: "Seoyeon", lang: "ko-KR", gender: "F", engines: ["generative"] },
  lisa: { polly: "Lisa", lang: "nl-BE", gender: "F", engines: ["generative"] },
  laura: { polly: "Laura", lang: "nl-NL", gender: "F", engines: ["generative"] },
  ewa: { polly: "Ewa", lang: "pl-PL", gender: "F", engines: ["generative"] },
  ola: { polly: "Ola", lang: "pl-PL", gender: "F", engines: ["generative"] },
  camila: { polly: "Camila", lang: "pt-BR", gender: "F", engines: ["generative"] },
  carolina: { polly: "Carolina", lang: "pt-BR", gender: "F", engines: ["generative"] },
  leo: { polly: "Leo", lang: "pt-BR", gender: "M", engines: ["generative"] },
} as const satisfies Record<string, { polly: string; lang: string; gender: "F" | "M"; engines: readonly ("generative" | "long-form")[] }>;
export type VideoVoice = keyof typeof VIDEO_VOICES;

const LANGUAGE: Record<string, string> = {
  "en-US": "US English", "en-GB": "British English", "en-AU": "Australian English", "en-IE": "Irish English", "en-IN": "Indian English", "en-NZ": "New Zealand English", "en-SG": "Singapore English", "en-ZA": "South African English",
  "fr-FR": "French", "fr-BE": "Belgian French", "fr-CA": "Canadian French", "es-ES": "Spanish (Spain)", "es-MX": "Mexican Spanish", "es-US": "US Spanish", "pt-BR": "Brazilian Portuguese",
  "de-DE": "German", "de-AT": "Austrian German", "de-CH": "Swiss German", "it-IT": "Italian", "nl-NL": "Dutch", "nl-BE": "Flemish", "pl-PL": "Polish", "fi-FI": "Finnish", "ko-KR": "Korean",
};

/** One line per language for the agent: "US English: ruth (F), matthew (M) …". */
export function voiceGuide(): string {
  const by = new Map<string, string[]>();
  for (const [id, v] of Object.entries(VIDEO_VOICES)) {
    const label = LANGUAGE[v.lang] ?? v.lang;
    by.set(label, [...(by.get(label) ?? []), `${id} (${v.gender}${(v.engines as readonly string[]).includes("long-form") ? ", narrator" : ""})`]);
  }
  return [...by].map(([lang, list]) => `${lang}: ${list.join(", ")}`).join("; ");
}
