import { useEffect, useMemo, useRef, useState } from "react";
import type { AchievementView, ChallengeView, ProgressionEvent, ProgressionSummary } from "@tutor/shared";
import { playChime, setSoundEnabled, soundEnabled } from "./sound.ts";
import "./journey.css";
import { Icon, type IconName } from "./icons.tsx";

/**
 * Learning Journey UI — shared by the tutor iframe and the demo LMS.
 * Pure presentation: every number shown comes from the server-computed ProgressionSummary.
 * Uses container queries so it adapts to the space it is given (side panel or full page).
 */

const REL = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
function relTime(iso: string) {
  const s = (Date.parse(iso) - Date.now()) / 1000;
  const abs = Math.abs(s);
  if (abs < 60) return "just now";
  if (abs < 3600) return REL.format(Math.round(s / 60), "minute");
  if (abs < 86_400) return REL.format(Math.round(s / 3600), "hour");
  return REL.format(Math.round(s / 86_400), "day");
}
function untilText(iso: string) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "resetting…";
  const h = Math.floor(ms / 3_600_000);
  const d = Math.floor(h / 24);
  return d >= 1 ? `${d}d ${h % 24}h left` : h >= 1 ? `${h}h ${Math.floor((ms % 3_600_000) / 60_000)}m left` : `${Math.max(1, Math.floor(ms / 60_000))}m left`;
}

const Card = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => (
  <section className={`min-w-0 rounded-xl border border-hairline bg-white p-5 shadow-[0_1px_2px_rgba(18,24,38,0.04)] ${className}`}>{children}</section>
);

function Bar({ value, className = "bg-brand-600", shine = false, label }: { value: number; className?: string; shine?: boolean; label?: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className="h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}>
      <div className={`jr-bar h-full rounded-full ${className} ${shine && pct > 0 && pct < 100 ? "jr-bar-shine" : ""}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

function LevelRing({ level, progress, size = 88 }: { level: number; progress: number; size?: number }) {
  const r = size / 2 - 7;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#eef1f6" strokeWidth={7} />
        <circle
          cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#2453d4" strokeWidth={7} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - progress)} style={{ transition: "stroke-dashoffset 0.9s cubic-bezier(.2,.8,.2,1)" }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-[11px] text-muted">Level</span>
        <span className="text-2xl font-medium leading-none text-slate-900">{level}</span>
      </div>
    </div>
  );
}

function Stat({ label, value, sub, icon }: { label: string; value: React.ReactNode; sub?: string; icon: IconName }) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-[13px] font-medium text-muted">
        <Icon name={icon} className={`h-4 w-4 ${icon === "flame" ? "text-streak" : ""}`} />
        {label}
      </div>
      <p className="mt-1 text-2xl font-medium tracking-tight text-slate-900">{value}</p>
      {sub && <p className="truncate text-xs text-slate-500">{sub}</p>}
    </Card>
  );
}

const DIFF: Record<ChallengeView["difficulty"], string> = {
  easy: "bg-emerald-50 text-emerald-700",
  medium: "bg-sky-50 text-sky-700",
  hard: "bg-rose-50 text-rose-700",
};

function ChallengeItem({ c }: { c: ChallengeView }) {
  const done = c.status === "completed";
  return (
    <li className={`rounded-lg p-3 ring-1 transition ${done ? "bg-emerald-50/60 ring-emerald-200" : "bg-slate-50/60 ring-slate-200"}`}>
      <div className="flex items-start gap-3">
        <span
          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-medium ${done ? "jr-pop bg-emerald-500 text-white" : "bg-white text-slate-400 ring-1 ring-slate-300"}`}
          aria-hidden
        >
          {done ? <Icon name="check" className="h-3.5 w-3.5" /> : null}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className={`text-sm font-medium ${done ? "text-emerald-900" : "text-slate-900"}`}>{c.title}</p>
            <span className={`rounded-full px-2 py-px text-[12px] font-medium capitalize ${DIFF[c.difficulty]}`}>{c.difficulty}</span>
          </div>
          <p className="mt-0.5 text-[13px] leading-snug text-slate-600">{c.description}</p>
          {c.reason && !done && <p className="mt-1 text-[12px] text-brand-700">{c.reason}</p>}
          <div className="mt-2 flex items-center gap-3">
            <div className="flex-1">
              <Bar value={c.progress / c.target} className={done ? "bg-emerald-500" : "bg-brand-500"} label={`${c.title} progress`} />
            </div>
            <span className="text-xs tabular-nums text-slate-500">
              {c.progress}/{c.target}
            </span>
          </div>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${done ? "bg-emerald-100 text-emerald-800" : "bg-amber-50 text-amber-700 ring-1 ring-amber-200"}`}>
          {done ? `${c.xpReward} XP earned` : `+${c.xpReward} XP`}
        </span>
      </div>
    </li>
  );
}

const ACH_ICON: Record<AchievementView["kind"], IconName> = { level_up: "star", streak_milestone: "flame", challenge_completed: "target", weekly_sweep: "trophy", lesson_completed: "book" };
const DAY_STYLE = {
  active: "bg-streak text-white",
  protected: "bg-sky-100 text-sky-700 ring-1 ring-sky-300",
  missed: "bg-slate-100 text-slate-400",
  today: "bg-white text-brand-700 ring-2 ring-dashed ring-brand-300",
  upcoming: "bg-slate-50 text-slate-300",
} as const;

const STREAK_TEXT: Record<ProgressionSummary["streak"]["status"], string> = {
  active_today: "You learned today — streak secured.",
  pending_today: "Complete a learning activity today to keep your streak going.",
  freeze_ready: "You missed a day — a streak freeze will protect your streak if you learn today.",
  inactive: "Complete a session with at least one exercise to start a streak.",
};

export function JourneyDashboard({ summary, title = "Your learning journey" }: { summary: ProgressionSummary; title?: string }) {
  const { level, streak, challenges } = summary;
  const toNext = level.nextLevel ? level.nextLevel.minXp - level.totalXp : 0;
  const weeklyDone = challenges.weekly.filter((c) => c.status === "completed").length;
  const remaining = challenges.weekly.filter((c) => c.status !== "completed");
  const dailyDone = challenges.daily.filter((c) => c.status === "completed").length;

  return (
    <div className="@container space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-xl font-medium tracking-tight text-slate-900">{title}</h2>
          <p className="text-sm text-slate-500">XP, streaks and challenges come only from learning you've actually done.</p>
        </div>
        <SoundToggle />
      </div>

      {/* Top section */}
      <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
        <Stat icon="star" label="Level" value={level.level} sub={level.name} />
        <Stat icon="bolt" label="Total XP" value={level.totalXp.toLocaleString()} sub={level.nextLevel ? `${toNext} XP to level ${level.nextLevel.level}` : "Max level reached"} />
        <Stat icon="flame" label="Current streak" value={<>{streak.current}<span className="ml-1 text-sm font-medium text-slate-500">{streak.current === 1 ? "day" : "days"}</span></>} sub={streak.status === "active_today" ? "Secured today" : streak.status === "inactive" ? "Start today" : "Learn today to extend"} />
        <Stat icon="medal" label="Longest streak" value={<>{streak.longest}<span className="ml-1 text-sm font-medium text-slate-500">{streak.longest === 1 ? "day" : "days"}</span></>} sub={`${streak.totalActiveDays} active learning days`} />
      </div>

      <div className="grid grid-cols-1 gap-4 @3xl:grid-cols-5">
        {/* Progression */}
        <Card className="@3xl:col-span-3">
          <div className="flex items-center gap-4">
            <LevelRing level={level.level} progress={level.progress} />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] text-muted">Current level</p>
              <p className="text-lg font-medium text-slate-900">{level.name}</p>
              <div className="mt-2">
                <Bar value={level.progress} shine label="Level progress" />
              </div>
              <p className="mt-1.5 flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-xs text-slate-500">
                <span className="tabular-nums">{level.totalXp.toLocaleString()} XP</span>
                {level.nextLevel ? (
                  <span>
                    Next: <span className="font-medium text-slate-700">Lv {level.nextLevel.level} · {level.nextLevel.name}</span> at {level.nextLevel.minXp.toLocaleString()} XP
                  </span>
                ) : (
                  <span className="font-medium text-brand-700">Highest level reached</span>
                )}
              </p>
            </div>
          </div>
          <h3 className="mt-5 text-sm font-medium text-slate-900">Recent XP</h3>
          {summary.recentXp.length === 0 ? (
            <p className="mt-2 text-sm text-slate-500">Solve an exercise with the tutor to earn your first XP.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100">
              {summary.recentXp.slice(0, 6).map((x) => (
                <li key={x.id} className="flex items-center gap-3 py-2 text-sm">
                  <span className="w-14 shrink-0 rounded-full bg-brand-50 py-0.5 text-center text-xs font-medium tabular-nums text-brand-700">+{x.amount}</span>
                  <span className="min-w-0 flex-1 truncate text-slate-700">{x.label}</span>
                  <span className="shrink-0 text-xs text-slate-400">{relTime(x.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* Streak calendar */}
        <Card className="@3xl:col-span-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium text-slate-900">This week</h3>
            <span className="text-xs text-slate-500">{summary.timezone.replace(/_/g, " ")}</span>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <Icon name="flame" className={`h-7 w-7 self-center ${streak.current > 0 ? "text-streak" : "text-slate-300"}`} />
            <span className="text-3xl font-medium text-slate-900">{streak.current}</span>
            <span className="text-sm text-slate-500">day streak</span>
          </div>
          <p className="mt-1 text-xs text-slate-600">{STREAK_TEXT[streak.status]}</p>
          <ol className="mt-4 grid grid-cols-7 gap-1.5" aria-label="Last 7 days">
            {summary.week.map((d) => (
              <li key={d.date} className="flex flex-col items-center gap-1">
                <span className="text-[12px] text-slate-400">{d.weekday.slice(0, 2)}</span>
                <span
                  className={`flex aspect-square w-full max-w-9 items-center justify-center rounded-xl text-xs font-medium ${DAY_STYLE[d.state]}`}
                  title={`${d.date}: ${d.state === "protected" ? "protected by a streak freeze" : d.state}`}
                >
                  {d.state === "active" ? <Icon name="check" className="h-3.5 w-3.5" /> : d.state === "protected" ? <Icon name="snow" className="h-3.5 w-3.5" /> : Number(d.date.slice(8))}
                </span>
              </li>
            ))}
          </ol>
          <div className="mt-4 flex items-center justify-between rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-800 ring-1 ring-sky-200">
            <span>
              <span className="inline-flex items-center gap-1.5"><Icon name="snow" className="h-3.5 w-3.5" /> Streak freezes: <b className="font-medium">{streak.freezes.available}</b>/{streak.freezes.max}</span>
            </span>
            <span className="text-right text-[11px] text-sky-700">Earned at milestones · covers 1 missed day</span>
          </div>
          <h4 className="mt-4 text-[13px] font-medium text-muted">Milestones</h4>
          <ol className="mt-2 flex flex-wrap gap-1.5">
            {streak.milestones.map((m) => (
              <li
                key={m.days}
                className={`rounded-full px-2.5 py-1 text-xs font-medium ${m.reached ? "bg-orange-50 text-streak ring-1 ring-orange-200" : streak.nextMilestone?.days === m.days ? "bg-white text-orange-700 ring-1 ring-orange-300" : "bg-slate-100 text-slate-400"}`}
                title={`${m.days}-day streak: +${m.xp} XP`}
              >
                {m.days}d
              </li>
            ))}
          </ol>
          {streak.nextMilestone && (
            <p className="mt-2 text-xs text-slate-500">
              {streak.nextMilestone.days - streak.current} more {streak.nextMilestone.days - streak.current === 1 ? "day" : "days"} to the {streak.nextMilestone.days}-day milestone (+{streak.nextMilestone.xp} XP)
            </p>
          )}
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 @3xl:grid-cols-2">
        {/* Daily challenges */}
        <Card>
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-medium text-slate-900"><Icon name="target" className="h-4 w-4 text-muted" />Daily challenges</h3>
            <span className="text-xs text-slate-500">{dailyDone}/{challenges.daily.length} done · {untilText(challenges.dailyResetsAt)}</span>
          </div>
          <ul className="mt-3 space-y-2">
            {challenges.daily.map((c) => <ChallengeItem key={c.id} c={c} />)}
          </ul>
        </Card>

        {/* Weekly challenges */}
        <Card>
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-medium text-slate-900"><Icon name="calendar" className="h-4 w-4 text-muted" />Weekly challenges</h3>
            <span className="text-xs text-slate-500">{untilText(challenges.weeklyResetsAt)}</span>
          </div>
          <div className="mt-3 rounded-lg bg-ground p-3 ring-1 ring-hairline">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-900">
                {weeklyDone}/{challenges.weekly.length} objectives complete
              </span>
              <span className={`rounded-full px-2 py-0.5 font-medium ${challenges.weeklyBonus.earned ? "bg-emerald-500 text-white" : "bg-white text-brand-700 ring-1 ring-brand-200"}`}>
                <span className="inline-flex items-center gap-1"><Icon name="trophy" className="h-3.5 w-3.5" />{challenges.weeklyBonus.earned ? `+${challenges.weeklyBonus.xp} XP earned` : `+${challenges.weeklyBonus.xp} XP bonus`}</span>
              </span>
            </div>
            <div className="mt-2">
              <Bar value={challenges.weekly.length ? weeklyDone / challenges.weekly.length : 0} className="bg-brand-600" label="Weekly progress" />
            </div>
            <p className="mt-1.5 text-[12px] text-slate-600">
              {remaining.length ? `Remaining: ${remaining.map((c) => c.objective.toLowerCase()).join(" · ")}` : "Every weekly objective completed — great week!"}
            </p>
          </div>
          <ul className="mt-3 space-y-2">
            {challenges.weekly.map((c) => <ChallengeItem key={c.id} c={c} />)}
          </ul>
        </Card>
      </div>

      {/* Recent achievements */}
      <Card>
        <h3 className="text-sm font-medium text-slate-900">Recent achievements</h3>
        {summary.achievements.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">Level-ups, streak milestones and completed challenges will appear here.</p>
        ) : (
          <ul className="mt-3 grid grid-cols-1 gap-2 @2xl:grid-cols-2">
            {summary.achievements.map((a) => (
              <li key={a.id} className="flex min-w-0 items-center gap-3 rounded-lg bg-ground p-3 ring-1 ring-hairline">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-white text-slate-700 ring-1 ring-hairline" aria-hidden>
                  <Icon name={ACH_ICON[a.kind]} className={`h-5 w-5 ${a.kind === "streak_milestone" ? "text-streak" : ""}`} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-900">{a.title}</p>
                  <p className="truncate text-xs text-slate-500">{a.detail}</p>
                </div>
                <div className="shrink-0 text-right">
                  {a.xp > 0 && <p className="text-xs font-medium text-brand-700">+{a.xp} XP</p>}
                  <p className="text-[11px] text-slate-400">{relTime(a.createdAt)}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function SoundToggle() {
  const [on, setOn] = useState(soundEnabled);
  return (
    <button
      onClick={() => {
        setSoundEnabled(!on);
        setOn(!on);
      }}
      aria-pressed={on}
      className="rounded-full bg-white px-3 py-1.5 text-xs font-medium text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"
    >
      <span className="inline-flex items-center gap-1.5"><Icon name={on ? "sound" : "mute"} className="h-3.5 w-3.5" />{on ? "Celebration sound on" : "Celebration sound off"}</span>
    </button>
  );
}

/** Compact header chip: level · XP · streak. */
export function JourneyChip({ summary, onClick, open }: { summary: ProgressionSummary; onClick: () => void; open?: boolean }) {
  return (
    <button
      onClick={onClick}
      aria-expanded={open}
      aria-label={`Learning journey: level ${summary.level.level}, ${summary.level.totalXp} XP, ${summary.streak.current} day streak`}
      className={`flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-medium ring-1 transition ${open ? "bg-brand-600 text-white ring-brand-600" : "bg-white text-slate-700 ring-slate-200 hover:bg-brand-50"}`}
    >
      <span className="inline-flex items-center gap-1"><Icon name="star" className="h-3.5 w-3.5" />Lv {summary.level.level}</span>
      <span className="hidden w-14 sm:block">
        <span className="block h-1.5 overflow-hidden rounded-full bg-brand-100">
          <span className="jr-bar block h-full rounded-full bg-brand-500" style={{ width: `${Math.round(summary.level.progress * 100)}%` }} />
        </span>
      </span>
      <span className="tabular-nums">{summary.level.totalXp} XP</span>
      <span className="inline-flex items-center gap-1"><Icon name="flame" className="h-3.5 w-3.5 text-streak" />{summary.streak.current}</span>
    </button>
  );
}

/** Today's goals strip (lobby / LMS home). */
export function TodayGoals({ summary }: { summary: ProgressionSummary }) {
  return (
    <ul className="space-y-1.5 text-left">
      {summary.challenges.daily.map((c) => (
        <li key={c.id} className="flex items-center gap-2 text-xs">
          <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] ${c.status === "completed" ? "bg-emerald-500 text-white" : "ring-1 ring-slate-300"}`}>{c.status === "completed" ? <Icon name="check" className="h-3 w-3" /> : null}</span>
          <span className={`min-w-0 flex-1 truncate ${c.status === "completed" ? "text-slate-400 line-through" : "text-slate-700"}`}>{c.title}</span>
          <span className="shrink-0 tabular-nums text-slate-400">{c.progress}/{c.target}</span>
          <span className="shrink-0 font-medium text-brand-700">+{c.xpReward}</span>
        </li>
      ))}
    </ul>
  );
}

// ───────────────────────────── Toasts (non-blocking, safe during a live session) ─────────────────────────────

interface Toast {
  id: number;
  icon: IconName;
  text: string;
  sub?: string;
}
let toastSeq = 0;

export function toastsFor(events: ProgressionEvent[]): Toast[] {
  const out: Toast[] = [];
  const xp = events.filter((e): e is Extract<ProgressionEvent, { kind: "xp" }> => e.kind === "xp");
  if (xp.length) out.push({ id: ++toastSeq, icon: "bolt", text: `+${xp.reduce((n, e) => n + e.amount, 0)} XP`, sub: xp.map((e) => e.label).join(" · ") });
  for (const e of events) {
    if (e.kind === "challenge_completed") out.push({ id: ++toastSeq, icon: "target", text: `${e.period === "daily" ? "Daily" : "Weekly"} challenge complete`, sub: e.title });
    if (e.kind === "level_up") out.push({ id: ++toastSeq, icon: "star", text: `Level ${e.toLevel} reached`, sub: e.name });
    if (e.kind === "streak_milestone") out.push({ id: ++toastSeq, icon: "flame", text: `${e.days}-day streak!`, sub: `+${e.xp} XP bonus` });
  }
  return out;
}

export function ToastStack({ toasts, onDone }: { toasts: Toast[]; onDone: (id: number) => void }) {
  useEffect(() => {
    if (!toasts.length) return;
    const t = setTimeout(() => onDone(toasts[0].id), 4200);
    return () => clearTimeout(t);
  }, [toasts, onDone]);
  return (
    <div className="pointer-events-none fixed bottom-20 left-4 z-40 flex max-w-[calc(100%-2rem)] flex-col gap-2 sm:max-w-sm" aria-live="polite">
      {toasts.slice(0, 3).map((t) => (
        <div key={t.id} className="jr-toast pointer-events-auto flex items-center gap-3 rounded-lg bg-slate-900/95 px-4 py-2.5 text-white shadow-lg">
          <Icon name={t.icon} className="h-5 w-5 text-white/80" />
          <div className="min-w-0">
            <p className="text-sm font-medium">{t.text}</p>
            {t.sub && <p className="truncate text-xs text-white/70">{t.sub}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}

// ───────────────────────────── Celebrations (shown only outside active conversation) ─────────────────────────────

const CONFETTI = ["#8b5cf6", "#f59e0b", "#10b981", "#ec4899", "#0ea5e9", "#f97316"];

export function Celebration({ items, onClose }: { items: AchievementView[]; onClose: (ids: number[]) => void }) {
  const lead = items.find((a) => a.kind === "level_up") ?? items.find((a) => a.kind === "streak_milestone") ?? items[0];
  const rest = items.filter((a) => a !== lead);
  const btn = useRef<HTMLButtonElement>(null);
  const pieces = useMemo(
    () => Array.from({ length: 36 }, (_, i) => ({ left: Math.random() * 100, dx: `${(Math.random() - 0.5) * 30}vw`, rot: `${Math.random() * 720 - 360}deg`, dur: `${2.2 + Math.random() * 1.6}s`, delay: `${Math.random() * 0.4}s`, color: CONFETTI[i % CONFETTI.length] })),
    [],
  );
  useEffect(() => {
    playChime();
    btn.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose(items.map((a) => a.id));
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, onClose]);
  if (!lead) return null;
  const total = items.reduce((n, a) => n + a.xp, 0);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden bg-slate-900/55 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={lead.title}>
      {pieces.map((p, i) => (
        <span key={i} className="jr-confetti" style={{ left: `${p.left}%`, background: p.color, ["--dx" as string]: p.dx, ["--rot" as string]: p.rot, ["--dur" as string]: p.dur, ["--delay" as string]: p.delay }} aria-hidden />
      ))}
      <div className="jr-pop relative w-full max-w-sm rounded-xl bg-white p-7 text-center shadow-[0_24px_48px_-12px_rgba(18,24,38,0.35)]">
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-lg bg-slate-900 text-white" aria-hidden>
          <Icon name={ACH_ICON[lead.kind]} className="h-8 w-8" />
        </div>
        {lead.kind === "level_up" ? (
          <>
            <p className="mt-5 text-[13px] text-muted">Level up</p>
            <div className="mt-2 flex items-center justify-center gap-3 text-slate-900">
              <span className="rounded-xl bg-slate-100 px-3 py-1 text-lg font-medium text-slate-500">{lead.fromLevel}</span>
              <span className="text-slate-400" aria-hidden>→</span>
              <span className="rounded-xl bg-brand-600 px-3 py-1 text-lg font-medium text-white">{lead.toLevel}</span>
            </div>
            <h2 className="mt-3 text-xl font-medium text-slate-900">{lead.title.replace(/^Level \d+: /, "")}</h2>
            <p className="mt-1 text-sm text-slate-600">Your consistent work is paying off. Keep exploring!</p>
          </>
        ) : (
          <>
            <h2 className="mt-5 text-xl font-medium text-slate-900">{lead.title}</h2>
            <p className="mt-1 text-sm text-slate-600">{lead.kind === "streak_milestone" ? "A real learning habit — well done!" : lead.detail}</p>
          </>
        )}
        {(total > 0 || rest.length > 0) && (
          <ul className="mt-4 space-y-1 rounded-lg bg-slate-50 p-3 text-left text-xs">
            {[lead, ...rest].map((a) => (
              <li key={a.id} className="flex items-center gap-2">
                <Icon name={ACH_ICON[a.kind]} className="h-4 w-4 text-slate-500" />
                <span className="min-w-0 flex-1 truncate text-slate-700">{a.title}</span>
                {a.xp > 0 && <span className="font-medium text-brand-700">+{a.xp} XP</span>}
              </li>
            ))}
          </ul>
        )}
        <button ref={btn} onClick={() => onClose(items.map((a) => a.id))} className="mt-6 h-11 w-full rounded-lg bg-slate-900 px-5 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2">
          Continue
        </button>
      </div>
    </div>
  );
}

/** Achievements worth a full-screen celebration (others are shown as toasts / in the list). */
export const celebratable = (s: ProgressionSummary | undefined) =>
  (s?.achievements ?? []).filter((a) => !a.seen && (a.kind === "level_up" || a.kind === "streak_milestone" || a.kind === "weekly_sweep" || a.kind === "lesson_completed"));
