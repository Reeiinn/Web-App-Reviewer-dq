"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { DialogPanel } from "@/components/ui/dialog-panel";
import { AppNav } from "@/components/ui/app-nav";
import { OnboardingTour } from "@/components/ui/onboarding-tour";
import { Avatar } from "@/components/ui/avatar";
import { Invite } from "@/components/ui/invite";
import { FilterSelect, type SelectOption } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  SummaryTile,
  SummaryTilesSkeleton,
} from "@/components/ui/summary-tile";
import { RosterTableSkeleton } from "./RosterSkeleton";
import { staffTitleFor } from "@/lib/helper/roles";
import { NUDGE_MAX_LENGTH, nudgeAge, nudgePresets } from "@/lib/helper/nudges";
import { PASSES_REQUIRED, passesLabel } from "@/lib/helper/practice-exam";
import {
  filterSearch,
  indexForSearch,
  searchNeedle,
} from "@/lib/helper/search";
import { examLabels, examTypes, type ExamType } from "@/lib/types/common";
import {
  readinessStatus,
  statusLabels,
  statusStyles,
  type ReadinessStatus,
} from "@/lib/helper/readiness";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Search,
  Trash2,
  Users,
  Zap,
} from "lucide-react";
import { useSession } from "next-auth/react";
import type { ResultMark } from "@/lib/types/exam-results";
import { ResultChip } from "./ResultChip";
import { RemoveSelected } from "./RemoveSelected";
import { pageCheckState, pruneSelection, togglePage } from "./roster-selection";
import { useSearchParams } from "next/navigation";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

type Recruiter = {
  id: string;
  name: string;
  email: string;
  role: "ADMIN" | "MANAGER";
  /** Profile photo as a data URL, null until the account uploads one. */
  image: string | null;
};

/** Where one reviewee stands on one track's practice exam. */
type ExamTrackResult = {
  examType: ExamType;
  /** Sittings completed, passed or not. */
  taken: number;
  passes: number;
  required: number;
  passed: boolean;
};

/** One reviewee's standing on one track, scored against that track alone. */
type ExamMastery = {
  examType: ExamType;
  /** The track's own readiness: its three study modes weighed equally. */
  readiness: number;
  flashcards: { mastered: number; total: number };
  memorization: { mastered: number; total: number };
  practice: { mastered: number; total: number };
};

type Reviewee = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  /** Whoever's invite link this reviewee signed up with. */
  manager: Recruiter | null;
  readiness: number;
  status: ReadinessStatus;
  flashcards: { mastered: number; total: number };
  memorize: { mastered: number; total: number; accuracy: number };
  /** Per-track figures, so the roster can say which exam they are ready for. */
  byExam: ExamMastery[];
  practice: { mastered: number; total: number };
  practiceExam: {
    taken: number;
    /** Tracks cleared: three passing sittings each. */
    passedTracks: number;
    tracks: ExamTrackResult[];
  };
  activity: { lastActivity: string | null };
  /** The exams the row is scored on; chosen is false until they pick. */
  focusTracks: { tracks: ExamType[]; chosen: boolean };
  /** Real licensing exam results staff have recorded, by exam. */
  results: Partial<Record<ExamType, ResultMark>>;
};

/** One reminder already sitting in a reviewee's bell. */
type SentNudge = {
  id: string;
  senderId: string | null;
  sender: string;
  message: string;
  createdAt: string;
  read: boolean;
};

const PAGE_SIZE = 15;

/**
 * The exams a row shows a result chip for: the ones picked, plus any carrying
 * a mark. A mark left on an exam the reviewee has since dropped has to be on
 * screen to be cleared.
 */
const chipTracks = (row: Reviewee) =>
  examTypes.filter(
    (examType) =>
      row.focusTracks.tracks.includes(examType) || row.results[examType],
  );

const sorts = {
  readiness_desc: "Overall Readiness (High to Low)",
  readiness_asc: "Overall Readiness (Low to High)",
  name_asc: "Name (A-Z)",
} as const;

type SortKey = keyof typeof sorts;

const sortOptions: readonly SelectOption<SortKey>[] = Object.entries(sorts).map(
  ([value, label]) => ({ value: value as SortKey, label }),
);

/**
 * "All Exams" is not a track the API knows — it means send no exam_type, which
 * scores every track and averages them.
 */
const examOptions: readonly SelectOption<ExamType | "ALL">[] = [
  { value: "ALL", label: "All Exams" },
  ...examTypes.map((value) => ({ value, label: examLabels[value] })),
];

const statusOptions: readonly SelectOption<ReadinessStatus | "ALL">[] = [
  { value: "ALL", label: "All Statuses" },
  { value: "EXAM_READY", label: "Exam Ready" },
  { value: "ON_TRACK", label: "On Track" },
  { value: "AT_RISK", label: "At Risk" },
];

function relativeTime(value: string | null) {
  if (!value) return "No activity yet";

  const diffMs = Date.now() - new Date(value).getTime();
  const minutes = Math.round(diffMs / 60000);
  if (minutes < 60) return `Active ${Math.max(1, minutes)}m ago`;

  const hours = Math.round(minutes / 60);
  if (hours < 24) return `Active ${hours}h ago`;

  const days = Math.round(hours / 24);
  return `Inactive ${days}d`;
}

/**
 * Per-track practice exam results for one reviewee.
 *
 * An average hid the thing a manager actually asks — which tracks has this
 * person passed — because a 78% mean says nothing about whether any single
 * track is finished. The dialog answers it one track at a time, with the
 * counter showing how far along the unfinished ones are.
 */
function ExamResults({ reviewee }: { reviewee: Reviewee }) {
  const { passedTracks, tracks } = reviewee.practiceExam;

  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger className="rv-press rv-press-soft rounded-lg border border-border px-2.5 py-1.5 text-xs font-bold text-[#0B2340] hover:border-[#C9A227] hover:bg-[#FFF8D6]">
        View
      </AlertDialog.Trigger>

      <AlertDialog.Portal>
        <DialogPanel width="30rem" animated>
          <AlertDialog.Title className="text-lg font-extrabold">
            Practice exams — {reviewee.name}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-1 text-sm text-muted-foreground">
            {passedTracks} of {tracks.length} tracks passed. A track is passed
            after {PASSES_REQUIRED} passing sittings.
          </AlertDialog.Description>

          <ul className="mt-4 flex flex-col gap-2">
            {tracks.map((track) => (
              <li
                key={track.examType}
                className="flex items-center justify-between gap-3 rounded-xl border border-border px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="font-bold">{examLabels[track.examType]}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {track.taken === 0
                      ? "No exams taken yet"
                      : `${track.taken} sitting${track.taken === 1 ? "" : "s"} · ${passesLabel(track.passes)} passed`}
                  </p>
                </div>

                <span
                  className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-bold uppercase tracking-wide ${
                    track.passed
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {track.passed ? "Passed" : "Not passed"}
                </span>
              </li>
            ))}
          </ul>

          <div className="mt-6 flex justify-end">
            <AlertDialog.Close className="rounded-lg border border-border px-3 py-2 text-sm font-bold transition hover:border-[#C9A227]">
              Close
            </AlertDialog.Close>
          </div>
        </DialogPanel>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

/** Meter colour for a track, on the same thresholds as the roster's status. */
const masteryTone = (readiness: number) =>
  ({
    EXAM_READY: "#10B981",
    ON_TRACK: "#FFD400",
    AT_RISK: "#E11D48",
  })[readinessStatus(readiness)];

/**
 * A reviewee's mastery broken out per exam.
 *
 * The roster's headline number averages the four tracks, which cannot answer
 * the question a manager actually asks — is this candidate ready to sit VUL?
 * One percentage per track answers it; the counts under each bar say which
 * study mode the percentage came from.
 */
function MasteryByExam({ reviewee }: { reviewee: Reviewee }) {
  return (
    <AlertDialog.Root>
      <AlertDialog.Trigger className="rv-press rv-press-soft rounded-lg border border-border px-2.5 py-1.5 text-xs font-bold text-[#0B2340] hover:border-[#C9A227] hover:bg-[#FFF8D6]">
        View
      </AlertDialog.Trigger>

      <AlertDialog.Portal>
        <DialogPanel width="32rem" animated>
          <AlertDialog.Title className="text-lg font-extrabold">
            Mastery by exam — {reviewee.name}
          </AlertDialog.Title>
          <AlertDialog.Description className="mt-1 text-sm text-muted-foreground">
            Each percentage is that exam&apos;s own mastery — flashcards,
            memorize and practice questions for that track. Overall:{" "}
            {reviewee.readiness}%
          </AlertDialog.Description>

          <ul className="mt-4 flex flex-col gap-2">
            {reviewee.byExam.map((exam) => (
              <li
                key={exam.examType}
                className="rounded-xl border border-border px-4 py-3"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <p className="font-bold">{examLabels[exam.examType]}</p>
                  <div className="flex shrink-0 items-baseline gap-2">
                    <span className="text-xs text-muted-foreground">
                      {statusLabels[readinessStatus(exam.readiness)]}
                    </span>
                    <span className="text-lg font-extrabold">
                      {exam.readiness}%
                    </span>
                  </div>
                </div>

                <Meter
                  value={exam.readiness}
                  tone={masteryTone(exam.readiness)}
                  full
                />

                <p className="mt-1.5 text-xs text-muted-foreground">
                  Flashcards {exam.flashcards.mastered}/{exam.flashcards.total}{" "}
                  · Memorize {exam.memorization.mastered}/
                  {exam.memorization.total} · Practice {exam.practice.mastered}/
                  {exam.practice.total}
                </p>
              </li>
            ))}
          </ul>

          <div className="mt-6 flex justify-end">
            <AlertDialog.Close className="rounded-lg border border-border px-3 py-2 text-sm font-bold transition hover:border-[#C9A227]">
              Close
            </AlertDialog.Close>
          </div>
        </DialogPanel>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function Meter({
  value,
  tone,
  full = false,
}: {
  value: number;
  tone: string;
  /** Fills its container instead of the table cell's fixed bar width. */
  full?: boolean;
}) {
  return (
    <div
      className={`mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#EFEAE0] ${full ? "w-full" : "w-28"}`}
    >
      <div
        className="h-full rounded-full"
        style={{ width: `${value}%`, background: tone }}
      />
    </div>
  );
}

/**
 * Sends a reviewee a reminder without leaving the roster.
 *
 * The presets are the point: a manager reading a row that says "Inactive 6d"
 * wants one press, not a blank box and a wording decision. The custom field is
 * folded away behind them for the case a preset does not fit.
 *
 * Both staff roles get this control on the same terms — the API decides who a
 * given manager may reach, since the roster being filtered is not a guarantee.
 */
function NudgeReviewee({
  reviewee,
  onSent,
  tourTarget = false,
}: {
  reviewee: Reviewee;
  onSent: (message: string) => void;
  /** Marks this row's trigger as the onboarding tour's "Nudge" stop. */
  tourTarget?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [custom, setCustom] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState<SentNudge[]>([]);
  const [viewer, setViewer] = useState<{ id: string; role: string } | null>(
    null,
  );
  const [deleting, setDeleting] = useState<string | null>(null);

  const trimmed = custom.trim();
  const tooLong = trimmed.length > NUDGE_MAX_LENGTH;

  function close(next: boolean) {
    if (sending) return; // never yank the dialog out from under a request
    setOpen(next);
    if (next) {
      loadSent();
    } else {
      setCustom("");
      setError("");
    }
  }

  async function loadSent() {
    try {
      const response = await fetch(`/api/admin/reviewees/${reviewee.id}/nudge`);
      if (!response.ok) return;
      const data = await response.json();
      setSent(data.nudges ?? []);
      setViewer(data.viewer ?? null);
    } catch {
      // The dialog still sends; only the history is missing.
    }
  }

  async function remove(id: string) {
    if (deleting) return;

    setDeleting(id);
    setError("");

    try {
      const response = await fetch(
        `/api/admin/reviewees/${reviewee.id}/nudge?nudge=${id}`,
        { method: "DELETE" },
      );
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        setError(data.error ?? "Could not delete this reminder.");
        setDeleting(null);
        return;
      }

      setSent((current) => current.filter((item) => item.id !== id));
      setDeleting(null);
    } catch {
      setError("Could not reach the server.");
      setDeleting(null);
    }
  }

  async function send(body: { preset?: string; message?: string }) {
    if (sending) return;

    setSending(true);
    setError("");

    try {
      const response = await fetch(
        `/api/admin/reviewees/${reviewee.id}/nudge`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        setError(data.error ?? "Could not send this reminder.");
        setSending(false);
        return;
      }

      setSending(false);
      setOpen(false);
      setCustom("");
      onSent(data.message ?? `Reminder sent to ${reviewee.name}.`);
    } catch {
      setError("Could not reach the server.");
      setSending(false);
    }
  }

  return (
    <AlertDialog.Root open={open} onOpenChange={close}>
      <AlertDialog.Trigger
        aria-label={`Send ${reviewee.name} a reminder`}
        data-tour={tourTarget ? "tour-nudge" : undefined}
        className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-bold text-muted-foreground transition hover:border-[#C9A227] hover:bg-[#FFF8D6] hover:text-[#0B2340]"
      >
        <Bell className="size-3.5" />
        Nudge
      </AlertDialog.Trigger>

      <AlertDialog.Portal>
        <DialogPanel animated>
          {/* Pinned, because the title is the only thing naming who receives
              this and it was the first thing to scroll away. */}
          <div className="rv-dialog-head">
            <AlertDialog.Title className="text-lg font-extrabold">
              Remind {reviewee.name}
            </AlertDialog.Title>
            <AlertDialog.Description className="mt-1 text-sm text-muted-foreground">
              They see it in their notifications the next time they open the
              app.
            </AlertDialog.Description>
          </div>

          <div className="mt-4 flex flex-col gap-2">
            {nudgePresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                disabled={sending}
                onClick={() => send({ preset: preset.id })}
                className="rounded-xl border border-border px-4 py-3 text-left transition hover:border-[#C9A227] hover:bg-[#FFF8D6] disabled:opacity-60"
              >
                <span className="block text-sm font-bold">{preset.label}</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {preset.message}
                </span>
              </button>
            ))}
          </div>

          <div className="mt-4 border-t border-border pt-4">
            <label
              htmlFor={`nudge-custom-${reviewee.id}`}
              className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground"
            >
              Write your own
            </label>
            <textarea
              id={`nudge-custom-${reviewee.id}`}
              value={custom}
              rows={3}
              disabled={sending}
              onChange={(event) => setCustom(event.target.value)}
              // 16px on a phone: iOS Safari zooms the page whenever a focused
              // field is smaller than that, which throws the sheet off centre
              // the moment the manager starts typing.
              className="mt-1.5 w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-base outline-none focus:border-[#C9A227] sm:text-sm"
            />
            <p
              className={`mt-1 text-xs ${tooLong ? "font-bold text-rose-700" : "text-muted-foreground"}`}
            >
              {trimmed.length} / {NUDGE_MAX_LENGTH}
            </p>
          </div>

          {sent.length > 0 && (
            <div className="mt-4 border-t border-border pt-4">
              <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
                Already sent
              </p>
              {/* The one section with no ceiling on its length. Capped and
                  scrolled on its own so a long history cannot push the presets
                  and the composer off the screen. */}
              <ul className="mt-2 flex max-h-42 flex-col gap-2 overflow-y-auto overscroll-contain">
                {sent.map((nudge) => {
                  // A unit manager unsends their own only; the Sales Manager
                  // owns the console and can clear any of them.
                  const mine =
                    viewer?.role === "ADMIN" || nudge.senderId === viewer?.id;

                  return (
                    <li
                      key={nudge.id}
                      className="flex items-start justify-between gap-3 rounded-xl border border-border px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="text-sm">{nudge.message}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {nudge.sender} · {nudgeAge(nudge.createdAt)} ·{" "}
                          {nudge.read ? "Read" : "Unread"}
                        </p>
                      </div>

                      {mine && (
                        <button
                          type="button"
                          aria-label="Delete this reminder"
                          disabled={deleting === nudge.id}
                          onClick={() => remove(nudge.id)}
                          // A full touch target on a phone: this destroys a
                          // record and it sits inches from Send.
                          className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 sm:size-8"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="mt-3 text-sm font-semibold text-rose-700"
            >
              {error}
            </p>
          )}

          {/* Pinned for the same reason as the title: these sat after every
              preset, the composer and the whole history, so on a phone the
              button the dialog was opened to press was a scroll away. Both go
              full width at 44px — the previous px-3 py-2 pair came to about 36
              and was crowded into the right edge, out of a left thumb's reach. */}
          <div className="rv-dialog-foot flex gap-2 sm:justify-end">
            <AlertDialog.Close
              disabled={sending}
              className="min-h-11 flex-1 rounded-lg border border-border px-3 text-sm font-bold transition hover:border-[#C9A227] disabled:opacity-60 sm:flex-none sm:py-2"
            >
              Cancel
            </AlertDialog.Close>
            <button
              type="button"
              aria-busy={sending}
              disabled={sending || !trimmed || tooLong}
              onClick={() => send({ message: trimmed })}
              className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-[#0B2340] px-3 text-sm font-bold text-white transition hover:bg-[#0F2E4D] disabled:opacity-40 sm:flex-none sm:py-2"
            >
              {sending && <Spinner />}
              {sending ? "Sending…" : "Send"}
            </button>
          </div>
        </DialogPanel>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function AdminPage() {
  const { data: session } = useSession();
  // Only an admin sees more than one recruiter's reviewees, so only an admin
  // needs the column saying whose they are.
  const isAdmin = session?.user?.role === "ADMIN";

  // "View recruits" on a unit manager's card lands here carrying that
  // manager's email. The roster already searches the recruiter's address for an
  // admin, so the link only has to seed the box the admin could have typed into
  // themselves — which leaves the filter visible, and clearable, rather than
  // hiding rows behind a mode the screen does not explain.
  const managerFilter = useSearchParams().get("manager") ?? "";

  const [roster, setRoster] = useState<Reviewee[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  /** A failed mark. Apart from error, which replaces the table it arose in. */
  const [markError, setMarkError] = useState("");
  const [notice, setNotice] = useState("");
  const [statusFilter, setStatusFilter] = useState<ReadinessStatus | "ALL">(
    "ALL",
  );
  const [sort, setSort] = useState<SortKey>("readiness_desc");
  const [search, setSearch] = useState(managerFilter);
  const [page, setPage] = useState(1);
  const [examType, setExamType] = useState<ExamType | "ALL">("ALL");
  /** Ticked rows, by reviewee id, across every page of the filtered list. */
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let active = true;
    setLoading(true);

    // The track scopes what every number means, so it is the server that
    // recomputes the roster rather than the table filtering rows it already has.
    const query =
      examType === "ALL" ? "" : `?exam_type=${encodeURIComponent(examType)}`;

    fetch(`/api/admin/reviewees${query}`)
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "Failed to load");
        return data as Reviewee[];
      })
      .then((data) => active && setRoster(data))
      .catch((loadError) => active && setError(loadError.message))
      .finally(() => active && setLoading(false));

    return () => {
      active = false;
    };
  }, [examType]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  const counts = useMemo(
    () => ({
      total: roster.length,
      ready: roster.filter((row) => row.status === "EXAM_READY").length,
      onTrack: roster.filter((row) => row.status === "ON_TRACK").length,
      atRisk: roster.filter((row) => row.status === "AT_RISK").length,
    }),
    [roster],
  );

  // The roster is folded once per load. An admin looking at everyone should be
  // able to pull up a manager's whole intake by typing that manager's name, so
  // the recruiter's details are part of the row's text for them.
  const index = useMemo(
    () =>
      indexForSearch(roster, (row) => [
        row.name,
        row.email,
        ...(isAdmin && row.manager
          ? [row.manager.name, row.manager.email]
          : []),
      ]),
    [roster, isAdmin],
  );

  // The box holds what was typed; the table follows a beat behind on a long
  // roster, so a keystroke never waits on fifteen rows re-rendering.
  const deferredSearch = useDeferredValue(search);

  const visible = useMemo(() => {
    const filtered = filterSearch(
      index,
      searchNeedle(deferredSearch),
      (row) => statusFilter === "ALL" || row.status === statusFilter,
    );

    return filtered.sort((a, b) => {
      if (sort === "name_asc") return a.name.localeCompare(b.name);
      if (sort === "readiness_asc") return a.readiness - b.readiness;
      return b.readiness - a.readiness;
    });
  }, [index, statusFilter, sort, deferredSearch]);

  // A filter, a search or a refetch can take rows out of view; their ticks go
  // with them, so a removal never covers a row nobody can see. Adjusted during
  // render rather than in an effect, so the stale selection is never painted.
  const [selectionBasis, setSelectionBasis] = useState(visible);
  if (selectionBasis !== visible) {
    setSelectionBasis(visible);
    setSelected((current) =>
      pruneSelection(
        current,
        visible.map((row) => row.id),
      ),
    );
  }

  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const rows = visible.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE,
  );

  const pageIds = rows.map((row) => row.id);
  const pageState = pageCheckState(selected, pageIds);
  const selectedRows = visible.filter((row) => selected.has(row.id));

  const share = (part: number) =>
    counts.total ? `${((part / counts.total) * 100).toFixed(1)}%` : "0%";

  return (
    <div className="min-h-screen bg-background text-foreground">
      <AppNav />
      <OnboardingTour />

      <main className="mx-auto w-full max-w-[1500px] px-6 py-8">
        <div className="grid gap-6 lg:grid-cols-[1.7fr_1fr] lg:items-start">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-3xl font-extrabold">Reviewee Directory</h1>
              <span className="rounded-full bg-[#0B2340] px-3 py-1 text-xs font-bold text-[#FFD400]">
                {counts.total} Candidates
              </span>
            </div>
            <p className="mt-1.5 text-sm text-muted-foreground">
              {examType === "ALL"
                ? "Live performance tracking of every candidate, scored on the exams they chose."
                : `Live performance tracking of every candidate, scored on ${examLabels[examType]} only.`}
            </p>
          </div>

          <Invite />
        </div>

        {/* Pinned to the screen: the row being marked can be a long way down
            the roster, well out of sight of the top of the page. */}
        <div className="fixed inset-x-4 bottom-5 z-40 flex flex-col items-center gap-2 sm:inset-x-auto sm:right-6 sm:items-end">
          {notice && (
            <p
              role="status"
              className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-800 shadow-lg"
            >
              {notice}
            </p>
          )}

          {markError && (
            <div
              role="alert"
              className="flex items-center gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-700 shadow-lg"
            >
              {markError}
              <button
                type="button"
                onClick={() => setMarkError("")}
                className="-my-3 -mr-2 min-h-11 px-2 font-bold underline"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>

        {/* The counts are tallied from the roster, so until it lands they
            would every one of them read a confident nought. */}
        {loading ? (
          <SummaryTilesSkeleton
            tiles={[
              { label: "Total Reviewees", tone: "bg-muted" },
              { label: "Exam Ready", tone: "bg-emerald-50" },
              { label: "On Track", tone: "bg-amber-50" },
              { label: "At Risk", tone: "bg-rose-50" },
            ]}
          />
        ) : (
        <div className="mt-7 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <SummaryTile
            label="Total Reviewees"
            value={counts.total}
            icon={Users}
            tone="bg-muted text-[#0B2340]"
          />
          <SummaryTile
            label="Exam Ready"
            value={counts.ready}
            hint={`(${share(counts.ready)})`}
            icon={CheckCircle2}
            tone="bg-emerald-50 text-emerald-700"
          />
          <SummaryTile
            label="On Track"
            value={counts.onTrack}
            hint={`(${share(counts.onTrack)})`}
            icon={Zap}
            tone="bg-amber-50 text-amber-700"
          />
          <SummaryTile
            label="At Risk"
            value={counts.atRisk}
            hint={`(${share(counts.atRisk)})`}
            icon={AlertTriangle}
            tone="bg-rose-50 text-rose-700"
          />
        </div>
        )}

        <div className="rv-card mt-6 flex flex-wrap items-end gap-6 p-5">
          <FilterSelect
            label="Exam Type"
            value={examType}
            onValueChange={(next) => {
              setExamType(next);
              setPage(1);
            }}
            options={examOptions}
            triggerClassName="w-60"
          />

          <FilterSelect
            label="Readiness Status"
            value={statusFilter}
            onValueChange={(next) => {
              setStatusFilter(next);
              setPage(1);
            }}
            options={statusOptions}
          />

          <FilterSelect
            label="Sort Candidates By"
            value={sort}
            onValueChange={setSort}
            options={sortOptions}
            triggerClassName="w-64"
          />

          <div className="flex gap-2">
            {(["AT_RISK", "ON_TRACK", "EXAM_READY"] as const).map((status) => (
              <button
                key={status}
                onClick={() => {
                  setStatusFilter(statusFilter === status ? "ALL" : status);
                  setPage(1);
                }}
                className={`rounded-full border px-4 py-2 text-xs font-bold transition ${
                  statusFilter === status
                    ? "border-[#0B2340] bg-[#0B2340] text-white"
                    : statusStyles[status]
                }`}
              >
                {statusLabels[status]}
              </button>
            ))}
          </div>

          <label className="ml-auto text-xs font-bold uppercase tracking-wide text-muted-foreground">
            {isAdmin ? "Search Reviewee or Unit Manager" : "Search Reviewee"}
            <div className="relative mt-1.5">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
                placeholder={
                  isAdmin ? "Name, email or unit manager" : "Name or email"
                }
                className="w-72 rounded-lg border border-border bg-card py-2 pl-9 pr-3 text-sm font-semibold text-foreground outline-none focus:border-[#0B2340]"
              />
            </div>
          </label>
        </div>

        {loading ? (
          <RosterTableSkeleton isAdmin={isAdmin} />
        ) : error ? (
          <p className="mt-8 text-sm font-semibold text-destructive">{error}</p>
        ) : rows.length === 0 ? (
          <div className="rv-card mt-6 p-10 text-center">
            <p className="font-bold">No candidates match these filters.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {roster.length === 0
                ? "No reviewees have been registered yet."
                : // The term the table was actually filtered by, so the message
                  // cannot name one the rows have not been matched against yet.
                  deferredSearch.trim()
                  ? `Nothing matches "${deferredSearch.trim()}". Try a different name or email.`
                  : "Try clearing the status filter."}
            </p>
          </div>
        ) : (
          <div data-tour="tour-roster" className="rv-card mt-6 overflow-hidden">
            {selected.size > 0 && (
              <div className="flex flex-wrap items-center gap-3 bg-[#0B2340] px-5 py-3 text-sm font-bold text-white">
                <span>{selected.size} selected</span>
                <button
                  type="button"
                  onClick={() => setSelected(new Set())}
                  className="rounded-lg border border-white/30 px-3 py-1.5 transition hover:bg-white/10"
                >
                  Clear
                </button>
                <RemoveSelected
                  reviewees={selectedRows.map(({ id, name }) => ({ id, name }))}
                  onRemoved={(removedIds) => {
                    const gone = new Set(removedIds);
                    setRoster((current) =>
                      current.filter((item) => !gone.has(item.id)),
                    );
                    setNotice(
                      `${removedIds.length} account${removedIds.length === 1 ? "" : "s"} removed`,
                    );
                  }}
                />
              </div>
            )}
            <div className="overflow-x-auto">
              {/* The Sales Manager's table carries an extra Recruited By
                  column, so it needs the wider floor before the cells start
                  wrapping mid-phrase. */}
              <table
                className={`w-full text-left text-sm ${isAdmin ? "min-w-[1560px]" : "min-w-[1340px]"}`}
              >
                <thead className="bg-[#0B2340] text-white">
                  <tr>
                    <th scope="col" className="w-12 px-5 py-4">
                      <input
                        type="checkbox"
                        aria-label="Select every reviewee on this page"
                        checked={pageState === "all"}
                        ref={(box) => {
                          if (box) box.indeterminate = pageState === "some";
                        }}
                        onChange={(event) =>
                          setSelected((current) =>
                            togglePage(current, pageIds, event.target.checked),
                          )
                        }
                        className="size-4 cursor-pointer accent-[#FFD400]"
                      />
                    </th>
                    {[
                      "Reviewee / Candidate",
                      ...(isAdmin ? ["Recruited By"] : []),
                      "Exams · Real Exam Result",
                      "Overall Readiness",
                      "Mastery by Exam",
                      "Memorize Acc.",
                      "Practice Exams",
                      "Activity",
                      "Status",
                      "Actions",
                    ].map((heading) => (
                      <th
                        key={heading}
                        scope="col"
                        className="whitespace-nowrap px-5 py-4 text-[11px] font-bold uppercase tracking-wide"
                      >
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>

                <tbody>
                  {rows.map((row, rowIndex) => (
                    <tr
                      key={row.id}
                      className={`border-t border-border align-top ${
                        selected.has(row.id) ? "bg-[#FFFBE6]" : ""
                      }`}
                    >
                      <td className="px-5 py-4">
                        <input
                          type="checkbox"
                          aria-label={`Select ${row.name}`}
                          checked={selected.has(row.id)}
                          onChange={(event) =>
                            setSelected((current) =>
                              togglePage(current, [row.id], event.target.checked),
                            )
                          }
                          className="mt-3 size-4 cursor-pointer accent-[#0B2340]"
                        />
                      </td>

                      <td className="px-5 py-4">
                        <div className="flex items-center gap-3">
                          <Avatar name={row.name} image={row.image} />
                          <div className="min-w-0">
                            <p className="font-bold">{row.name}</p>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {row.email}
                            </p>
                          </div>
                        </div>
                      </td>

                      {isAdmin && (
                        <td className="px-5 py-4">
                          {row.manager ? (
                            <div className="flex items-center gap-2.5">
                              <Avatar
                                name={row.manager.name}
                                image={row.manager.image}
                                size="size-8"
                              />
                              <div className="min-w-0">
                                <p className="font-semibold">
                                  {row.manager.name}
                                </p>
                                <p className="mt-0.5 text-xs text-muted-foreground">
                                  {staffTitleFor(row.manager.role)} ·{" "}
                                  {row.manager.email}
                                </p>
                              </div>
                            </div>
                          ) : (
                            <p className="text-xs text-muted-foreground">
                              No recruiter on record
                            </p>
                          )}
                        </td>
                      )}

                      <td className="px-5 py-4">
                        {row.focusTracks.chosen ? (
                          <div className="flex max-w-64 flex-wrap gap-1.5">
                            {chipTracks(row).map((examType) => (
                              <ResultChip
                                key={examType}
                                revieweeId={row.id}
                                revieweeName={row.name}
                                examType={examType}
                                mark={row.results[examType]}
                                onError={(message) => {
                                  setNotice("");
                                  setMarkError(message);
                                }}
                                onChange={(results, message) => {
                                  setRoster((current) =>
                                    current.map((item) =>
                                      item.id === row.id
                                        ? { ...item, results }
                                        : item,
                                    ),
                                  );
                                  setMarkError("");
                                  setNotice(message);
                                }}
                              />
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            Hasn&apos;t chosen exams yet
                          </p>
                        )}
                      </td>

                      <td className="px-5 py-4">
                        <div className="flex items-baseline gap-2">
                          <span className="font-bold">{row.readiness}%</span>
                          <span className="text-xs text-muted-foreground">
                            {statusLabels[readinessStatus(row.readiness)]}
                          </span>
                        </div>
                        <Meter
                          value={row.readiness}
                          tone={
                            row.status === "AT_RISK" ? "#E11D48" : "#FFD400"
                          }
                        />
                      </td>

                      <td className="px-5 py-4">
                        <MasteryByExam reviewee={row} />
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          {row.byExam.length} exam
                          {row.byExam.length === 1 ? "" : "s"} tracked
                        </p>
                      </td>

                      <td className="px-5 py-4 font-semibold">
                        {row.memorize.accuracy}%
                      </td>

                      <td className="px-5 py-4">
                        <ExamResults reviewee={row} />
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          {row.practiceExam.passedTracks} of{" "}
                          {row.practiceExam.tracks.length} passed
                        </p>
                      </td>

                      <td className="whitespace-nowrap px-5 py-4 font-semibold">
                        {relativeTime(row.activity.lastActivity)}
                      </td>

                      <td className="px-5 py-4">
                        <span
                          className={`inline-block whitespace-nowrap rounded-full border px-3 py-1 text-xs font-bold ${statusStyles[row.status]}`}
                        >
                          {statusLabels[row.status]}
                        </span>
                      </td>

                      <td className="px-5 py-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <NudgeReviewee
                            reviewee={row}
                            tourTarget={rowIndex === 0}
                            onSent={(message) => setNotice(message)}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-4 text-sm">
              <p className="text-muted-foreground">
                Showing {(currentPage - 1) * PAGE_SIZE + 1} to{" "}
                {Math.min(currentPage * PAGE_SIZE, visible.length)} of{" "}
                {visible.length} reviewees
              </p>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                  disabled={currentPage === 1}
                  className="rounded-lg border border-border px-3 py-1.5 font-semibold disabled:opacity-40"
                >
                  Previous
                </button>
                <span className="px-2 font-semibold">
                  {currentPage} / {pageCount}
                </span>
                <button
                  onClick={() =>
                    setPage((current) => Math.min(pageCount, current + 1))
                  }
                  disabled={currentPage === pageCount}
                  className="rounded-lg border border-border px-3 py-1.5 font-semibold disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
