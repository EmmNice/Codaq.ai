import { Bell, BrainCircuit, Database, Gauge, Gift, KeyRound, ShieldCheck, User, UserCog } from "lucide-react-native";

/**
 * Settings sections. Things the sidebar already has are not repeated here: Integrations (GitHub,
 * GitLab, hosting), Plans & billing (the plan card) and the theme (account menu). Old links to those
 * pages forward there.
 */
export interface SettingsItem {
  id: string;
  label: string;
  icon: typeof User;
  description: string;
}

export const SECTIONS: { title: string; items: SettingsItem[] }[] = [
  {
    title: "Account",
    items: [
      { id: "profile", label: "Profile", icon: User, description: "Your name and how you appear" },
      { id: "account", label: "Account", icon: UserCog, description: "Email, plan and account ID" },
      { id: "security", label: "Security", icon: ShieldCheck, description: "Password and sessions" },
      { id: "referrals", label: "Refer & earn $10", icon: Gift, description: "You and a friend each get $10 in building credit" },
    ],
  },
  {
    title: "AI & alerts",
    items: [
      { id: "agent", label: "AI & agent", icon: BrainCircuit, description: "Ask first or Autonomous, Plan mode" },
      { id: "spending", label: "Spending limit", icon: Gauge, description: "Monthly AI limit, warnings and tasks at once" },
      { id: "notifications", label: "Notifications", icon: Bell, description: "Agent alerts and email" },
      { id: "api", label: "API integration", icon: KeyRound, description: "Use your own OpenAI, Anthropic, Gemini or OpenRouter key" },
    ],
  },
  { title: "Data", items: [{ id: "data", label: "Data & privacy", icon: Database, description: "Export your apps, legal, delete your account" }] },
];

