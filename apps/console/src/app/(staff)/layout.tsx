import { StaffSession } from "@/components/staff-session";

export default function StaffLayout({ children }: { children: React.ReactNode }) {
  return <StaffSession>{children}</StaffSession>;
}
