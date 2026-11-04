"use client";

import { MailPage } from "@/components/mail-page";

/** Codaq's own emails to customers: announcements, promotions and important notices. */
export default function EmailPage() {
  return <MailPage channel="email" />;
}
