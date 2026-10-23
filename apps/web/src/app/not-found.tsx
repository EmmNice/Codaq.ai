import Link from "next/link";
import { LogoMark } from "@codaq/ui";

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center px-5 text-center">
      <LogoMark className="size-14" animated />
      <h1 className="mt-6 text-3xl font-bold text-white">Page not found</h1>
      <p className="mt-2 text-slate">The page you&apos;re looking for doesn&apos;t exist.</p>
      <Link href="/" className="btn-primary mt-8">
        Back to Codaq
      </Link>
    </div>
  );
}
