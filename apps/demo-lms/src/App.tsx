import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import type { ProgressionSummary, XapiStatement } from "@tutor/shared";
// Shared, presentation-only Learning Journey components (data comes from the tutor API via this LMS's backend).
import { Celebration, celebratable, JourneyDashboard, TodayGoals } from "../../tutor/src/journey/JourneyDashboard.tsx";
import { Icon, type IconName } from "../../tutor/src/journey/icons.tsx";

/* Visual system: see ../DESIGN.md (taste-skill rules + awesome-design-md structure). */

interface Course {
  id: string;
  title: string;
  description: string;
  objectives: string[];
  modules: { id: string; title: string; summary: string; keyPoints: string[] }[];
  exercises: { id: string; title: string; prompt: string; type: string }[];
  exerciseActivityIds: Record<string, string>;
}
type Page = "dashboard" | "course" | "journey" | "records";
type TutorMode = "course_tutor" | "platform_guide";

/** Verb → semantic dot colour (colour carries meaning only). */
const VERB_DOT: Record<string, string> = {
  launched: "bg-slate-400",
  answered: "bg-amber-500",
  mastered: "bg-emerald-600",
  completed: "bg-brand-600",
};

export default function App() {
  const [page, setPage] = useState<Page>("dashboard");
  const [course, setCourse] = useState<Course>();
  const [learner, setLearner] = useState("");
  const [statements, setStatements] = useState<XapiStatement[]>([]);
  const [tutor, setTutor] = useState<TutorMode | null>(null);
  const [journey, setJourney] = useState<ProgressionSummary | null>();
  const [dismissed, setDismissed] = useState<Set<number>>(() => new Set());

  const loadJourney = useCallback(() => {
    fetch("/lms-api/progression").then((r) => (r.ok ? r.json() : undefined)).then((d) => d && setJourney(d.summary)).catch(() => {});
  }, []);
  // Refresh whenever new learning records arrive (rewards are computed from the same server-side events).
  useEffect(loadJourney, [loadJourney, statements.length]);
  const pendingCelebrations = tutor ? [] : celebratable(journey ?? undefined).filter((a) => !dismissed.has(a.id));
  const ack = (ids: number[]) => {
    setDismissed((d) => new Set([...d, ...ids]));
    void fetch("/lms-api/progression/ack", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids }) });
  };

  useEffect(() => {
    fetch("/lms-api/course").then((r) => r.json()).then((d) => {
      setCourse(d.course);
      setLearner(d.learner.displayName);
    });
    const poll = () => fetch("/lms-api/xapi/statements").then((r) => r.json()).then((d) => setStatements(d.statements)).catch(() => {});
    poll();
    const t = setInterval(poll, 2000);
    return () => clearInterval(t);
  }, []);

  const masteredIds = new Set(statements.filter((s) => s.verb.display["en-US"] === "mastered").map((s) => s.object.id));
  const mastered = course ? course.exercises.filter((e) => masteredIds.has(course.exerciseActivityIds[e.id])).length : 0;
  const pct = course?.exercises.length ? Math.round((mastered / course.exercises.length) * 100) : 0;
  const go = (p: Page) => {
    setPage(p);
    window.scrollTo({ top: 0 });
  };

  const nav: { id: Page; label: string; icon: IconName; meta?: string }[] = [
    { id: "dashboard", label: "Home", icon: "home" },
    { id: "course", label: "My course", icon: "book", meta: course ? `${pct}%` : undefined },
    { id: "journey", label: "Learning journey", icon: "trophy", meta: journey ? `Lv ${journey.level.level}` : undefined },
    { id: "records", label: "Learning records", icon: "records", meta: String(statements.length) },
  ];

  return (
    <div className="min-h-full md:flex">
      {/* Sidebar (desktop) / top bar (phone) */}
      <aside className="sticky top-0 z-30 border-b border-hairline bg-white md:fixed md:inset-y-0 md:left-0 md:flex md:w-[248px] md:flex-col md:border-b-0 md:border-r" aria-label="Main">
        <div className="flex h-14 items-center gap-2.5 px-4 md:h-16 md:px-5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-ink text-sm font-medium text-white" aria-hidden>M</div>
          <div className="leading-tight">
            <p className="text-[15px] font-medium tracking-tight">Mobiletic Academy</p>
            <p className="text-[13px] text-muted">Demo LMS</p>
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-3 pb-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:flex-col md:overflow-visible md:px-3 md:pb-0 md:pt-2">
          {nav.map((n) => (
            <button
              key={n.id}
              onClick={() => go(n.id)}
              aria-current={page === n.id ? "page" : undefined}
              className={`focus-ring flex h-10 shrink-0 items-center gap-2.5 rounded-lg px-3 text-left text-[14px] font-medium transition-colors md:h-9 ${page === n.id ? "bg-soft text-ink" : "text-body hover:bg-soft/70 hover:text-ink"}`}
            >
              <Icon name={n.icon} className={`h-[18px] w-[18px] ${page === n.id ? "text-brand-600" : "text-muted"}`} />
              <span className="whitespace-nowrap">{n.label}</span>
              {n.meta && <span className="ml-auto hidden pl-3 text-[13px] tabular-nums text-muted md:inline">{n.meta}</span>}
            </button>
          ))}
        </nav>
        <div className="mt-auto hidden space-y-3 p-3 md:block">
          <button onClick={() => setTutor("platform_guide")} className="focus-ring card card-link flex w-full items-start gap-3 p-3 text-left">
            <Icon name="help" className="mt-0.5 h-[18px] w-[18px] text-muted" />
            <span>
              <span className="block text-[14px] font-medium">Need help with the platform?</span>
              <span className="block text-[13px] text-muted">Ask the AI platform guide</span>
            </span>
          </button>
          <div className="flex items-center gap-2.5 border-t border-hairline px-1 pt-3">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-soft text-[13px] font-medium text-body" aria-hidden>
              {learner.slice(0, 1) || "·"}
            </span>
            <div className="leading-tight">
              <p className="text-[14px] font-medium">{learner || " "}</p>
              <p className="text-[13px] text-muted">Learner</p>
            </div>
          </div>
        </div>
      </aside>

      <main className="min-w-0 flex-1 md:pl-[248px]">
        <div className="mx-auto max-w-[1120px] px-4 py-6 sm:px-8 sm:py-10">
          {!course ? (
            <p className="text-muted">Loading…</p>
          ) : page === "dashboard" ? (
            <Dashboard learner={learner} course={course} pct={pct} mastered={mastered} masteredIds={masteredIds} openCourse={() => go("course")} recent={statements.slice(0, 6)} journey={journey} openJourney={() => go("journey")} onHelp={() => setTutor("platform_guide")} />
          ) : page === "journey" ? (
            journey ? (
              <JourneyDashboard summary={journey} title={`${learner}'s learning journey`} />
            ) : (
              <EmptyJourney onOpen={() => go("course")} />
            )
          ) : page === "course" ? (
            <CoursePage course={course} masteredIds={masteredIds} onTutor={() => setTutor("course_tutor")} recent={statements.slice(0, 8)} pct={pct} mastered={mastered} />
          ) : (
            <Records statements={statements} onClear={() => fetch("/lms-api/xapi/statements", { method: "DELETE" }).then(() => setStatements([]))} />
          )}
        </div>
      </main>

      {tutor && (
        <TutorModal
          mode={tutor}
          onClose={() => {
            setTutor(null);
            loadJourney();
          }}
        />
      )}
      {pendingCelebrations.length > 0 && <Celebration items={pendingCelebrations} onClose={ack} />}
    </div>
  );
}

// ───────────────────────────── Building blocks ─────────────────────────────

function PageHeader({ title, lead, children }: { title: string; lead?: string; children?: React.ReactNode }) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-[28px] font-medium leading-tight tracking-[-0.02em] sm:text-[32px]">{title}</h1>
        {lead && <p className="mt-2 max-w-[62ch] text-[16px] leading-relaxed text-body">{lead}</p>}
      </div>
      {children}
    </header>
  );
}

function Section({ title, action, children, className = "" }: { title: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`card p-5 sm:p-6 ${className}`}>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-[16px] font-medium">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Progress({ value, done }: { value: number; done?: boolean }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-soft" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)}>
      <div className={`h-full rounded-full transition-[width] duration-700 ${done ? "bg-emerald-600" : "bg-brand-600"}`} style={{ width: `${value}%` }} />
    </div>
  );
}

function Status({ done }: { done: boolean }) {
  return done ? (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[13px] font-medium text-emerald-700">
      <Icon name="check" className="h-3.5 w-3.5" /> Mastered
    </span>
  ) : (
    <span className="inline-flex shrink-0 items-center rounded-full bg-soft px-2.5 py-0.5 text-[13px] font-medium text-muted">Not mastered yet</span>
  );
}

function TextLink({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className="focus-ring group inline-flex items-center gap-1 rounded text-[14px] font-medium text-brand-700 hover:text-brand-800">
      {children}
      <Icon name="arrow" className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5" />
    </button>
  );
}

// ───────────────────────────── Home ─────────────────────────────

function Dashboard(p: {
  learner: string;
  course: Course;
  pct: number;
  mastered: number;
  masteredIds: Set<string>;
  openCourse: () => void;
  recent: XapiStatement[];
  journey: ProgressionSummary | null | undefined;
  openJourney: () => void;
  onHelp: () => void;
}) {
  const next = p.course.exercises.find((e) => !p.masteredIds.has(p.course.exerciseActivityIds[e.id]));
  return (
    <div>
      <PageHeader title={`Welcome back, ${p.learner}`} lead="Pick up where you left off. Your tutor is ready when you are." />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section className="card p-6 sm:p-8">
          <p className="text-[13px] font-medium text-muted">Continue learning · Programming, beginner</p>
          <h2 className="mt-2 text-[22px] font-medium leading-snug tracking-[-0.01em]">{p.course.title}</h2>
          <p className="mt-2 max-w-[60ch] text-[16px] leading-relaxed text-body">{p.course.description}</p>
          <div className="mt-6 flex items-center gap-4">
            <div className="flex-1">
              <Progress value={p.pct} done={p.pct === 100} />
            </div>
            <span className="text-[14px] tabular-nums text-muted">
              {p.mastered} of {p.course.exercises.length} exercises mastered
            </span>
          </div>
          {next && (
            <div className="mt-6 flex items-center gap-3 rounded-lg bg-soft px-4 py-3">
              <Icon name="target" className="h-[18px] w-[18px] text-muted" />
              <p className="min-w-0 text-[14px] text-body">
                Next up: <span className="font-medium text-ink">{next.title}</span>
              </p>
            </div>
          )}
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button onClick={p.openCourse} className="btn btn-primary w-full sm:w-auto">
              Continue course
            </button>
            <button onClick={p.onHelp} className="btn btn-secondary w-full sm:w-auto md:hidden">
              Ask the platform guide
            </button>
          </div>
        </section>

        <Section title="Recent activity" action={<span className="text-[13px] text-muted">From the AI tutor</span>}>
          <EventFeed items={p.recent} />
        </Section>
      </div>

      <JourneySnapshot journey={p.journey} open={p.openJourney} />

      <h2 className="mb-4 mt-10 text-[16px] font-medium">More courses</h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {[
          { t: "Algebra essentials", d: "Equations, functions and graphs, step by step." },
          { t: "Effective feedback", d: "Give and receive feedback that helps people grow." },
        ].map((c) => (
          <div key={c.t} className="card p-5">
            <span className="inline-flex rounded-full bg-soft px-2.5 py-0.5 text-[13px] font-medium text-muted">Coming soon</span>
            <h3 className="mt-3 text-[16px] font-medium text-body">{c.t}</h3>
            <p className="mt-1 text-[14px] text-muted">{c.d}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function JourneySnapshot({ journey, open }: { journey: ProgressionSummary | null | undefined; open: () => void }) {
  if (journey === undefined) return null;
  if (!journey)
    return (
      <section className="card mt-4 flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <Icon name="trophy" className="mt-0.5 h-5 w-5 text-muted" />
          <div>
            <h2 className="text-[16px] font-medium">Start your learning journey</h2>
            <p className="mt-1 text-[14px] text-muted">Earn XP, build a streak and complete daily challenges by working with the AI tutor.</p>
          </div>
        </div>
      </section>
    );
  const { level, streak } = journey;
  return (
    <section className="card mt-4 grid grid-cols-1 divide-y divide-hairline md:grid-cols-[1fr_1fr_1.4fr] md:divide-x md:divide-y-0">
      <div className="p-5 sm:p-6">
        <p className="flex items-center gap-2 text-[13px] font-medium text-muted">
          <Icon name="star" className="h-4 w-4" /> Level {level.level}
        </p>
        <p className="mt-1 text-[20px] font-medium tracking-[-0.01em]">{level.name}</p>
        <div className="mt-3">
          <Progress value={level.progress * 100} />
        </div>
        <p className="mt-2 text-[13px] tabular-nums text-muted">
          {level.totalXp} XP{level.nextLevel ? ` · ${level.nextLevel.minXp - level.totalXp} to level ${level.nextLevel.level}` : ""}
        </p>
      </div>
      <div className="p-5 sm:p-6">
        <p className="flex items-center gap-2 text-[13px] font-medium text-muted">
          <Icon name="flame" className="h-4 w-4 text-streak" /> Streak
        </p>
        <p className="mt-1 text-[20px] font-medium tracking-[-0.01em]">
          {streak.current} {streak.current === 1 ? "day" : "days"}
        </p>
        <div className="mt-3 flex gap-1" aria-label="Last 7 days">
          {journey.week.map((d) => (
            <span key={d.date} title={d.date} className={`h-1.5 flex-1 rounded-full ${d.state === "active" ? "bg-streak" : d.state === "protected" ? "bg-sky-400" : "bg-soft"}`} />
          ))}
        </div>
        <p className="mt-2 text-[13px] text-muted">
          Longest {streak.longest} · {streak.totalActiveDays} active days
        </p>
      </div>
      <div className="p-5 sm:p-6">
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-[13px] font-medium text-muted">
            <Icon name="target" className="h-4 w-4" /> Today's challenges
          </p>
          <TextLink onClick={open}>View journey</TextLink>
        </div>
        <TodayGoals summary={journey} />
      </div>
    </section>
  );
}

function EmptyJourney({ onOpen }: { onOpen: () => void }) {
  return (
    <div>
      <PageHeader title="Learning journey" />
      <section className="card flex flex-col items-start gap-4 p-6 sm:p-8">
        <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-soft text-muted">
          <Icon name="sparkle" className="h-5 w-5" />
        </span>
        <div>
          <h2 className="text-[20px] font-medium tracking-[-0.01em]">Your journey starts with your first session</h2>
          <p className="mt-2 max-w-[56ch] text-[16px] leading-relaxed text-body">Work on an exercise with the AI tutor to earn XP, start a streak and unlock daily challenges.</p>
        </div>
        <button onClick={onOpen} className="btn btn-primary w-full sm:w-auto">
          Open my course
        </button>
      </section>
    </div>
  );
}

// ───────────────────────────── Course ─────────────────────────────

function CoursePage(p: { course: Course; masteredIds: Set<string>; onTutor: () => void; recent: XapiStatement[]; pct: number; mastered: number }) {
  const [mod, setMod] = useState(p.course.modules[0]?.id);
  const current = p.course.modules.find((m) => m.id === mod);
  return (
    <div>
      <p className="mb-3 text-[13px] text-muted">My course</p>
      <PageHeader title={p.course.title} lead={p.course.description}>
        <button onClick={p.onTutor} className="btn btn-primary w-full sm:w-auto">
          <Icon name="video" />
          Talk to AI tutor
        </button>
      </PageHeader>

      <div className="mb-8 flex flex-wrap items-center gap-x-6 gap-y-3 text-[14px] text-muted">
        <span className="flex items-center gap-2">
          <Icon name="layers" className="h-4 w-4" /> {p.course.modules.length} modules
        </span>
        <span className="flex items-center gap-2">
          <Icon name="target" className="h-4 w-4" /> {p.course.exercises.length} exercises
        </span>
        <span className="flex min-w-[220px] flex-1 items-center gap-3 sm:max-w-xs">
          <span className="flex-1">
            <Progress value={p.pct} done={p.pct === 100} />
          </span>
          <span className="tabular-nums">{p.pct}% mastered</span>
        </span>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[220px_minmax(0,1fr)] xl:grid-cols-[220px_minmax(0,1fr)_280px]">
        <aside className="space-y-6 lg:sticky lg:top-8 lg:self-start">
          <div>
            <h2 className="mb-2 px-2 text-[13px] font-medium text-muted">Modules</h2>
            <ol className="space-y-0.5">
              {p.course.modules.map((m, i) => (
                <li key={m.id}>
                  <button
                    onClick={() => setMod(m.id)}
                    aria-current={mod === m.id}
                    className={`focus-ring flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left text-[14px] transition-colors ${mod === m.id ? "bg-white text-ink shadow-[inset_0_0_0_1px_var(--color-hairline)]" : "text-body hover:bg-white/70"}`}
                  >
                    <span className={`mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[12px] tabular-nums ${mod === m.id ? "bg-ink text-white" : "bg-soft text-muted"}`}>{i + 1}</span>
                    <span className={mod === m.id ? "font-medium" : ""}>{m.title}</span>
                  </button>
                </li>
              ))}
            </ol>
          </div>
          <div className="px-2">
            <h2 className="mb-2 text-[13px] font-medium text-muted">You will be able to</h2>
            <ul className="space-y-2">
              {p.course.objectives.map((o) => (
                <li key={o} className="flex gap-2 text-[14px] leading-snug text-body">
                  <Icon name="check" className="mt-0.5 h-4 w-4 text-muted" />
                  {o}
                </li>
              ))}
            </ul>
          </div>
        </aside>

        <div className="min-w-0 space-y-4">
          {current && (
            <article className="card p-6 sm:p-8">
              <h2 className="text-[22px] font-medium leading-snug tracking-[-0.01em]">{current.title}</h2>
              <p className="mt-3 max-w-[68ch] text-[16px] leading-[1.7] text-body">{current.summary}</p>
              {current.keyPoints.length > 0 && (
                <ul className="mt-5 space-y-2.5 border-t border-hairline pt-5">
                  {current.keyPoints.map((k) => (
                    <li key={k} className="flex gap-3 text-[16px] leading-relaxed text-body">
                      <span className="mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700">
                        <Icon name="check" className="h-3.5 w-3.5" />
                      </span>
                      {k}
                    </li>
                  ))}
                </ul>
              )}
            </article>
          )}

          <h2 className="pt-4 text-[16px] font-medium">Exercises</h2>
          {p.course.exercises.map((e, i) => {
            const done = p.masteredIds.has(p.course.exerciseActivityIds[e.id]);
            return (
              <article key={e.id} className="card p-5 sm:p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[13px] text-muted">Exercise {i + 1}</p>
                    <h3 className="mt-0.5 text-[17px] font-medium leading-snug">{e.title.replace(/^Exercise \d+ — /, "")}</h3>
                  </div>
                  <Status done={done} />
                </div>
                <pre className="mt-4 overflow-x-auto whitespace-pre-wrap rounded-lg border border-hairline bg-ground p-4 font-mono text-[13.5px] leading-relaxed text-body">{e.prompt}</pre>
                <div className="mt-4">
                  <button onClick={p.onTutor} className="btn btn-secondary w-full sm:w-auto">
                    Work on it with the AI tutor
                    <Icon name="arrow" className="h-4 w-4" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>

        <Section title="Live learning events" className="h-fit lg:col-span-2 xl:col-span-1 xl:sticky xl:top-8" action={<span className="flex items-center gap-1.5 text-[13px] text-muted"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />Live</span>}>
          <p className="-mt-2 mb-4 text-[13px] text-muted">xAPI statements received server-to-server from the tutor.</p>
          <EventFeed items={p.recent} />
        </Section>
      </div>
    </div>
  );
}

function EventFeed({ items }: { items: XapiStatement[] }) {
  if (!items.length) return <p className="text-[14px] text-muted">No events yet. Launch the tutor to see them here.</p>;
  return (
    <ul className="divide-y divide-hairline">
      {items.map((s) => {
        const verb = s.verb.display["en-US"];
        return (
          <li key={s.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
            <span className={`h-2 w-2 shrink-0 rounded-full ${VERB_DOT[verb] ?? "bg-slate-300"}`} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[14px] text-ink">{Object.values(s.object.definition?.name ?? {})[0] ?? s.object.id}</p>
              <p className="text-[13px] capitalize text-muted">
                {verb} · {new Date(s.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </p>
            </div>
            {s.result?.score?.scaled !== undefined && <span className="text-[13px] tabular-nums text-muted">{Math.round(s.result.score.scaled * 100)}%</span>}
          </li>
        );
      })}
    </ul>
  );
}

// ───────────────────────────── Records ─────────────────────────────

function Records({ statements, onClear }: { statements: XapiStatement[]; onClear: () => void }) {
  const [open, setOpen] = useState<string>();
  const counts = ["launched", "answered", "mastered", "completed"].map((v) => [v, statements.filter((s) => s.verb.display["en-US"] === v).length] as const);
  return (
    <div>
      <PageHeader title="Learning records" lead="xAPI statements delivered by the AI tutor backend to this LMS's signed callback endpoint.">
        <button onClick={onClear} className="btn btn-secondary w-full sm:w-auto">
          Clear demo data
        </button>
      </PageHeader>
      {/* 1px gaps over a hairline-coloured ground draw the dividers at every breakpoint */}
      <div className="card mb-6 grid grid-cols-2 gap-px overflow-hidden bg-hairline sm:grid-cols-4">
        {counts.map(([v, n]) => (
          <div key={v} className="bg-white p-5">
            <p className="flex items-center gap-2 text-[13px] font-medium capitalize text-muted">
              <span className={`h-2 w-2 rounded-full ${VERB_DOT[v]}`} />
              {v}
            </p>
            <p className="mt-1 text-[30px] font-medium tabular-nums tracking-[-0.02em]">{n}</p>
          </div>
        ))}
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-[14px]">
          <thead className="border-b border-hairline text-[13px] text-muted">
            <tr>
              <th className="px-5 py-3 font-medium">Time</th>
              <th className="px-5 py-3 font-medium">Verb</th>
              <th className="px-5 py-3 font-medium">Activity</th>
              <th className="px-5 py-3 font-medium">Result</th>
              <th className="px-5 py-3 font-medium">Actor (pseudonym)</th>
            </tr>
          </thead>
          <tbody>
            {statements.length === 0 && (
              <tr>
                <td colSpan={5} className="px-5 py-12 text-center text-muted">No statements received yet.</td>
              </tr>
            )}
            {statements.map((s) => {
              const verb = s.verb.display["en-US"];
              const r = s.result;
              return (
                <Fragment key={s.id}>
                  <tr onClick={() => setOpen(open === s.id ? undefined : s.id)} className="cursor-pointer border-b border-hairline last:border-0 hover:bg-ground">
                    <td className="whitespace-nowrap px-5 py-3 tabular-nums text-muted">{new Date(s.timestamp).toLocaleTimeString()}</td>
                    <td className="px-5 py-3">
                      <span className="flex items-center gap-2 capitalize">
                        <span className={`h-2 w-2 rounded-full ${VERB_DOT[verb]}`} />
                        {verb}
                      </span>
                    </td>
                    <td className="px-5 py-3">
                      <p className="font-medium">{Object.values(s.object.definition?.name ?? {})[0]}</p>
                      <p className="max-w-xs truncate text-[13px] text-muted">{s.object.id}</p>
                    </td>
                    <td className="px-5 py-3 text-[13px] text-body">
                      {r?.score?.scaled !== undefined && <span className="mr-2 tabular-nums">Score {Math.round(r.score.scaled * 100)}%</span>}
                      {r?.success !== undefined && <span className="mr-2">{r.success ? "Success" : "Not yet"}</span>}
                      {r?.duration && <span className="font-mono">{r.duration}</span>}
                    </td>
                    <td className="px-5 py-3 font-mono text-[13px] text-muted">{s.actor.account.name}</td>
                  </tr>
                  {open === s.id && (
                    <tr className="border-b border-hairline">
                      <td colSpan={5} className="bg-ground px-5 py-4">
                        <pre className="overflow-x-auto font-mono text-[12.5px] leading-relaxed text-body">{JSON.stringify(s, null, 2)}</pre>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ───────────────────────────── Tutor modal ─────────────────────────────

/** Reusable integration pattern: ask OUR backend for a launch URL, open it in an iframe modal. */
function TutorModal({ mode, onClose }: { mode: TutorMode; onClose: () => void }) {
  const [state, setState] = useState<{ status: "loading" | "ready" | "error"; launchUrl?: string; sessionId?: string; error?: string }>({ status: "loading" });
  const sessionRef = useRef<string>(undefined);
  const dialog = useRef<HTMLDivElement>(null);

  const request = () => {
    setState({ status: "loading" });
    fetch("/lms-api/tutor-sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }) })
      .then(async (r) => {
        const b = await r.json();
        if (!r.ok) throw new Error(b.error ?? "Could not start the tutor.");
        sessionRef.current = b.sessionId;
        setState({ status: "ready", launchUrl: b.launchUrl, sessionId: b.sessionId });
      })
      .catch((e: Error) => setState({ status: "error", error: e.message }));
  };

  useEffect(() => {
    request();
    dialog.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => {
    // Host-side termination guarantees the session (and its data) is closed and `completed` is emitted.
    if (sessionRef.current) void fetch(`/lms-api/tutor-sessions/${sessionRef.current}/end`, { method: "POST" });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/60 p-2 sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="AI tutor"
        className="flex h-full max-h-[880px] w-full max-w-6xl flex-col overflow-hidden rounded-xl bg-white shadow-[0_24px_48px_-12px_rgba(18,24,38,0.25)] outline-none"
      >
        <div className="flex h-12 items-center justify-between border-b border-hairline px-4">
          <p className="flex items-center gap-2 text-[14px] font-medium">
            <Icon name="video" className="h-4 w-4 text-muted" />
            AI video tutor{mode === "platform_guide" && <span className="text-muted">· Platform guide</span>}
          </p>
          <button onClick={close} aria-label="Close tutor" className="focus-ring flex h-9 w-9 items-center justify-center rounded-lg text-muted hover:bg-soft hover:text-ink">
            <Icon name="close" className="h-[18px] w-[18px]" />
          </button>
        </div>
        <div className="relative flex-1 bg-[#060b1d]">
          {state.status === "loading" && (
            <div className="flex h-full flex-col items-center justify-center gap-3">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/15 border-t-white/80" />
              <p className="text-[14px] text-slate-300">Preparing a secure tutor session…</p>
            </div>
          )}
          {state.status === "error" && (
            <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
              <p className="max-w-sm text-[15px] text-slate-200">{state.error}</p>
              <button onClick={request} className="btn bg-white text-ink hover:bg-slate-100">
                Try again
              </button>
            </div>
          )}
          {state.status === "ready" && (
            <iframe title="AI Video Tutor" src={state.launchUrl} allow="microphone; camera; display-capture" referrerPolicy="no-referrer" className="h-full w-full border-0" />
          )}
        </div>
      </div>
    </div>
  );
}
