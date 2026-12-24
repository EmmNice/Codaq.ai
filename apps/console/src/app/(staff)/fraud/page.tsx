"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** FraudShield moved into "FraudShield & security"; keep old links working. */
export default function FraudRedirect() {
  const router = useRouter();
  useEffect(() => router.replace("/security"), [router]);
  return null;
}
