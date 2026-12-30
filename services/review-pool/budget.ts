// USD in integer millionths. Leave headroom for fees, rounding and late billing.
export const monthly = 4_700_000;
const daily = 150_000;
// Worst case for one text-only Decider v1.2 request: 262144 * $0.02/M.
export const hold = 5_243;
export const micros = (value: number) => Math.ceil(value * 1_000_000);
const dayMs = 86_400_000;
export type Kind = 'high' | 'keyword' | 'sample' | 'art';
export type Account = { remaining: number; spent: number; checked: number };

export function fresh(now: number) {
  const day = Math.floor(now / dayMs);
  return {
    day,
    month: new Date(now).toISOString().slice(0, 7),
    spent: 0,
    reported: 0,
    today: 0,
    remaining: 0,
    checked: 0,
    freeTimes: [] as number[],
    pause: 0,
    paidPause: 0,
    freeCalls: 0,
    paidCalls: 0,
    frozen: false,
    seen: [] as { id: string; time: number }[],
  };
}
type Ledger = ReturnType<typeof fresh>;

export function roll(ledger: Ledger, now: number) {
  const next = fresh(now);
  if (next.day === ledger.day) return ledger;
  next.freeTimes = ledger.freeTimes;
  next.seen = ledger.seen;
  next.pause = ledger.pause;
  next.paidPause = ledger.paidPause;
  if (next.month === ledger.month) {
    next.spent = ledger.spent;
    next.reported = ledger.reported;
    next.frozen = ledger.frozen;
  }
  return next;
}

export function reconcile(ledger: Ledger, account: Account) {
  if (Math.floor(account.checked / dayMs) !== ledger.day) return false;
  // Only tighten within the day. Other applications can also draw from this pool.
  ledger.remaining = ledger.checked ? Math.min(ledger.remaining, account.remaining) : account.remaining;
  ledger.checked = account.checked;
  ledger.reported = Math.max(ledger.reported ?? 0, account.spent);
  ledger.spent = Math.max(ledger.spent, ledger.reported);
  return true;
}

export function canUseFree(l: Ledger, now: number) {
  l.freeTimes = l.freeTimes.filter((t) => t > now - 60_000);
  return l.remaining > 0 && now >= l.pause && l.freeTimes.length < 20;
}

// Run without any awaits between the read, reservation and durable write.
export function reserve(l: Ledger, kind: Kind, now: number, paidReady: boolean, draw: number) {
  if (!l.checked || now - l.checked > 300_000 || now < l.checked) return;
  if (canUseFree(l, now)) {
    l.remaining--;
    l.freeTimes.push(now);
    l.freeCalls++;
    return 'free';
  }
  if (!paidReady || l.frozen || now < l.paidPause || (l.day + 1) * dayMs - now < 60_000) return;
  const required = kind === 'high' || kind === 'keyword';
  if (kind === 'art' && draw >= 0.2) return;
  const share = required ? 1 : 0.8;
  if (l.today + hold > daily * share || l.spent + hold > monthly * share) return;
  l.today += hold;
  l.spent += hold;
  l.paidCalls++;
  return 'paid';
}

// A timeout, crash or missing usage never returns the reserved amount to the pool.
export function settle(l: Ledger, day: number, cost: unknown) {
  if (l.day !== day || typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) return;
  const charge = micros(cost);
  if (charge > hold) l.frozen = true;
  l.today += charge - hold;
  l.spent = Math.max(l.spent + charge - hold, l.reported ?? 0);
}
