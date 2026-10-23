import Link from "next/link";
import { Logo } from "@codaq/ui";

export function AuthShell({ title, subtitle, children, footer }: {
  title: string;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center overflow-hidden px-5 py-16">
      <div aria-hidden className="grid-bg absolute inset-0 -z-10 [mask-image:radial-gradient(ellipse_at_center,black_20%,transparent_70%)]" />
      <div aria-hidden className="absolute top-[-14rem] left-1/2 -z-10 h-[28rem] w-[44rem] -translate-x-1/2 rounded-full bg-pink/20 blur-[130px]" />
      <Link href="/" className="mb-10" aria-label="Codaq home">
        <Logo markClassName="size-9" textClassName="text-2xl" />
      </Link>
      <div className="card w-full max-w-md p-7 shadow-[0_0_80px_-30px_rgb(255_19_240/0.6)] sm:p-8">
        <h1 className="text-2xl font-bold text-white">{title}</h1>
        {subtitle && <p className="mt-2 text-sm text-slate">{subtitle}</p>}
        <div className="mt-7">{children}</div>
      </div>
      {footer && <div className="mt-6 text-sm text-slate">{footer}</div>}
    </div>
  );
}
