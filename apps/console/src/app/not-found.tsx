import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 text-center">
      <p className="text-white">Page not found.</p>
      <Link href="/" className="btn-outline">
        Back to overview
      </Link>
    </div>
  );
}
