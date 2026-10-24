/** "Coming soon" badges for the Codaq mobile app, in the stores' standard black badge style. */
function AppleLogo() {
  return (
    <svg viewBox="0 0 384 512" className="size-[26px] fill-[#fff]" aria-hidden>
      <path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z" />
    </svg>
  );
}

function PlayLogo() {
  return (
    <svg viewBox="0 0 512 512" className="size-6" aria-hidden>
      <path fill="#00d7fe" d="M48 32 L284 268 L48 504 C38 498 32 487 32 474 V62 C32 49 38 38 48 32Z" />
      <path fill="#00f076" d="M48 32 C55 28 64 27 73 31 L355 194 L284 268 Z" />
      <path fill="#ff3a44" d="M48 504 L284 268 L355 342 L73 505 C64 509 55 508 48 504Z" />
      <path fill="#ffd400" d="M355 194 L447 247 C470 260 470 276 447 289 L355 342 L284 268 Z" />
    </svg>
  );
}

function Badge({ logo, small, big }: { logo: React.ReactNode; small: string; big: string }) {
  return (
    <span
      role="img"
      aria-label={`${small} ${big}, coming soon`}
      className="keep-dark relative inline-flex h-11 min-w-[148px] items-center gap-2 rounded-[10px] border border-[#a6a6a6] bg-black pr-4 pl-3 text-[#fff] select-none"
    >
      {logo}
      <span className="flex flex-col leading-none text-[#fff]">
        <span className="text-[10px]">{small}</span>
        <span className="mt-[3px] text-[17px] font-semibold tracking-tight">{big}</span>
      </span>
      <span className="absolute -top-2 right-2 rounded-full bg-pink px-1.5 py-0.5 text-[9px] leading-none font-semibold text-[#fff]">Soon</span>
    </span>
  );
}

export function StoreBadges() {
  return (
    <div>
      <p className="text-sm font-semibold text-white">Codaq on your phone</p>
      <p className="mt-1 text-sm text-slate">Coming soon to iPhone and Android.</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Badge logo={<AppleLogo />} small="Download on the" big="App Store" />
        <Badge logo={<PlayLogo />} small="GET IT ON" big="Google Play" />
      </div>
    </div>
  );
}
