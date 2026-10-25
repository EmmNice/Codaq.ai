import { Bell, Bot, KeyRound, CreditCard, Database, Link2, Palette, ShieldCheck, User, UserCog } from "lucide-react-native";

/** Settings sections, same order, labels and descriptions as the web's settings page. */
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
    title: "Workspace",
    items: [
      { id: "appearance", label: "Appearance", icon: Palette, description: "Light, dark or match your device" },
      { id: "agent", label: "AI & agent", icon: Bot, description: "Default AI mode and autonomy" },
      { id: "notifications", label: "Notifications", icon: Bell, description: "Agent alerts and email" },
      { id: "api", label: "API integration", icon: KeyRound, description: "Use your own OpenAI, Anthropic, Gemini or OpenRouter key" },
      { id: "connections", label: "Connected accounts", icon: Link2, description: "GitHub, GitLab and hosting" },
      { id: "billing", label: "Usage & billing", icon: CreditCard, description: "Credits, plan and recent usage" },
    ],
  },
  { title: "Data", items: [{ id: "data", label: "Data & privacy", icon: Database, description: "Export your apps, legal, delete your account" }] },
];

