/**
 * The shadcn/ui Tailwind theme (colours and radii from CSS variables), applied to the Tailwind
 * Play CDN in the preview and on published pages of projects that use shadcn/ui (they have a
 * components.json). A constant: project JavaScript config files are never evaluated.
 * The CSS variables themselves come from the project's stylesheet (kit module ui-shadcn).
 */
const color = (name: string) => `hsl(var(--${name}))`;
const pair = (name: string) => ({ DEFAULT: color(name), foreground: color(`${name}-foreground`) });

export const SHADCN_TAILWIND_CONFIG: Record<string, unknown> = {
  darkMode: ["class"],
  theme: {
    container: { center: true, padding: "2rem", screens: { "2xl": "1400px" } },
    extend: {
      colors: {
        border: color("border"),
        input: color("input"),
        ring: color("ring"),
        background: color("background"),
        foreground: color("foreground"),
        primary: pair("primary"),
        secondary: pair("secondary"),
        destructive: pair("destructive"),
        muted: pair("muted"),
        accent: pair("accent"),
        popover: pair("popover"),
        card: pair("card"),
      },
      borderRadius: { lg: "var(--radius)", md: "calc(var(--radius) - 2px)", sm: "calc(var(--radius) - 4px)" },
    },
  },
};
