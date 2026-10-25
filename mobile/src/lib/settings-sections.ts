import { Bell, Bot, Database, KeyRound, ShieldCheck, User, UserCog } from "lucide-react-native";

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
    ],
  },
  {
    title: "AI & alerts",
    items: [
      { id: "agent", label: "AI & agent", icon: Bot, description: "Default AI mode and autonomy" },
      { id: "notifications", label: "Notifications", icon: Bell, description: "Agent alerts and email" },
      { id: "api", label: "API integration", icon: KeyRound, description: "Use your own OpenAI, Anthropic, Gemini or OpenRouter key" },
    ],
  },
  { title: "Data", items: [{ id: "data", label: "Data & privacy", icon: Database, description: "Export your apps, legal, delete your account" }] },
];

