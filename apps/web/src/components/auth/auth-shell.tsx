import Image from "next/image";
import Link from "next/link";
import { Logo } from "@codaq/ui";

/**
 * Two-column auth layout: form on the left, product photo on the right (hidden on small
 * screens). Used by log in, sign up and password reset.
 */
export function AuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="grid min-h-dvh bg-obsidian lg:grid-cols-[1fr_1.05fr]">
      <div className="flex flex-col px-6 py-8 sm:px-12">
        <Link href="/" aria-label="Codaq home" className="w-fit">
          <Logo markClassName="size-7" textClassName="text-xl" />
        </Link>
        <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-12">
          <h1 className="text-3xl font-medium tracking-tight text-white">{title}</h1>
          {subtitle && <p className="mt-2 text-[15px] text-slate">{subtitle}</p>}
          <div className="mt-8">{children}</div>
          {footer && <div className="mt-8 text-sm text-slate">{footer}</div>}
        </div>
        <p className="text-xs text-slate">© {new Date().getFullYear()} Codaq</p>
      </div>

      <div className="relative hidden overflow-hidden lg:block">
        <Image src="/images/team-building.jpg" alt="" fill priority sizes="50vw" className="object-cover" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-black/10" />
        <div className="absolute inset-x-0 bottom-0 p-12">
          <p className="max-w-lg text-4xl leading-tight font-medium tracking-tight text-white">Describe it. Watch it run. Publish it.</p>
          <ul className="mt-6 space-y-2 text-[15px] text-white/80">
            <li>Live preview while the code is written</li>
            <li>Every change saved as a version you can restore</li>
            <li>Your code is yours to download or deploy anywhere</li>
          </ul>
        </div>
      </div>
    </div>
  );
}

/** Divider with a centered label, e.g. "or". */
export function AuthDivider({ label }: { label: string }) {
  return (
    <div className="my-6 flex items-center gap-3 text-xs text-slate">
      <span className="h-px flex-1 bg-line" />
      {label}
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}
