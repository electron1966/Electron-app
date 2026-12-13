import { ShieldAlert } from 'lucide-react';

export const DISCLAIMER =
  'Paper trading with simulated money. Prices may be simulated. AI signals are generated from technical indicators for education only – they are not financial advice.';

export function DisclaimerBar() {
  return (
    <div className="flex items-center justify-center gap-2 border-b border-warn/30 bg-warn/10 px-3 py-1 text-center text-[11px] text-warn">
      <ShieldAlert size={12} className="shrink-0" aria-hidden />
      <span className="hidden sm:inline">{DISCLAIMER}</span>
      <span className="sm:hidden">Paper trading · AI signals are not financial advice</span>
    </div>
  );
}
