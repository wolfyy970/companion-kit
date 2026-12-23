import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConversationAdapter, CreateTopicInput } from "./adapter.js";
import type { Topic, Who } from "./types.js";
import { TopicBoard, TopicList } from "./TopicBoard.js";
import { TopicPage } from "./TopicPage.js";
import { ViewSwitch, type ConversationView } from "./ViewSwitch.js";
import { InlineConfirm } from "../confirm/InlineConfirm.js";
import { PlusIcon } from "./icons.js";
import { ErrorState } from "../status/States.js";
import { Spinner } from "../primitives/StatusBits.js";

export interface ConversationBoardProps {
  adapter: ConversationAdapter;
  /** The reader, for the reply box. */
  viewer: Who;
  /** Board or list. Controlled, or pass defaultView for uncontrolled. */
  view?: ConversationView;
  defaultView?: ConversationView;
  onViewChange?: (view: ConversationView) => void;
  /** A topic to open on first render, e.g. from a deep link. */
  initialTopicId?: string | null;
  /** Called whenever the open topic changes. */
  onTopicChange?: (id: string | null) => void;
  /** Chapter title above the board. */
  title?: string;
  subtitle?: string;
  /** Base path for topic hrefs, so a card is a real link. Default "#/topic/". */
  hrefBase?: string;
  /** The clock for relative times. Defaults to now; pass a fixed Date for deterministic tests. */
  now?: Date;
  /** Hide the compose button when no createTopic exists. */
  allowCreate?: boolean;
}

type LoadState = "loading" | "ready" | "error";

/**
 * The adapter-driven conversation board: list, open a topic, reply, resolve,
 * reopen, hand over and create. Re-renders on adapter.subscribe changes.
 */
export function ConversationBoard({
  adapter,
  viewer,
  view,
  defaultView = "board",
  onViewChange,
  initialTopicId = null,
  onTopicChange,
  title = "Conversations",
  subtitle,
  hrefBase = "#/topic/",
  now,
  allowCreate = true,
}: ConversationBoardProps) {
  const [innerView, setInnerView] = useState<ConversationView>(defaultView);
  const currentView = view ?? innerView;
  const setView = (next: ConversationView) => {
    if (view === undefined) setInnerView(next);
    onViewChange?.(next);
  };

  const [topics, setTopics] = useState<Topic[]>([]);
  const [load, setLoad] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState("");
  const [openId, setOpenId] = useState<string | null>(initialTopicId);
  const [topic, setTopic] = useState<Topic | null>(null);
  const [topicLoading, setTopicLoading] = useState(false);
  const [topicError, setTopicError] = useState("");
  const [composing, setComposing] = useState(false);
  const mounted = useRef(true);

  const clock = now ?? new Date();

  const refreshList = useCallback(async () => {
    try {
      const next = await adapter.listTopics();
      if (!mounted.current) return;
      setTopics(next);
      setLoad("ready");
      setLoadError("");
    } catch (err) {
      if (!mounted.current) return;
      setLoadError(err instanceof Error && err.message ? err.message : "Could not load conversations.");
      setLoad((s) => (s === "ready" ? "ready" : "error"));
    }
  }, [adapter]);

  const refreshTopic = useCallback(
    async (id: string) => {
      setTopicLoading(true);
      try {
        const next = await adapter.getTopic(id);
        if (!mounted.current) return;
        setTopic(next);
        setTopicError("");
      } catch (err) {
        if (!mounted.current) return;
        setTopicError(err instanceof Error && err.message ? err.message : "Could not load this conversation.");
      } finally {
        if (mounted.current) setTopicLoading(false);
      }
    },
    [adapter],
  );

  useEffect(() => {
    mounted.current = true;
    void refreshList();
    const unsub = adapter.subscribe?.(() => {
      void refreshList();
    });
    return () => {
      mounted.current = false;
      unsub?.();
    };
  }, [adapter, refreshList]);

  useEffect(() => {
    if (!openId) {
      setTopic(null);
      return;
    }
    void refreshTopic(openId);
    const unsub = adapter.subscribe?.(() => {
      void refreshTopic(openId);
    });
    return () => unsub?.();
  }, [adapter, openId, refreshTopic]);

  const setOpen = (id: string | null) => {
    setOpenId(id);
    onTopicChange?.(id);
  };

  const topicsById = useMemo(() => new Map(topics.map((t) => [t.id, t])), [topics]);

  if (openId) {
    const shown = topic && topic.id === openId ? topic : topicsById.get(openId) ?? null;
    return (
      <div className="conv-root">
        {topicError && !shown ? (
          <ErrorState
            title="Could not open this conversation"
            description={topicError}
            onRetry={() => void refreshTopic(openId)}
            className="conv-error"
          />
        ) : !shown ? (
          <div className="conv-loading" role="status" aria-live="polite">
            <Spinner />
            <span>Opening conversation</span>
          </div>
        ) : (
          <TopicPage
            topic={shown}
            labels={adapter.groupLabels}
            now={clock}
            back={{ label: "Conversations", href: "#/", onBack: () => setOpen(null) }}
            viewer={viewer}
            onReply={adapter.reply ? (text) => adapter.reply!(shown.id, text).then(() => refreshTopic(shown.id)) : undefined}
            onResolve={adapter.resolve ? (text) => adapter.resolve!(shown.id).then(() => refreshTopic(shown.id)) : undefined}
          >
            <TopicActions adapter={adapter} topic={shown} onChanged={() => void refreshTopic(shown.id)} />
          </TopicPage>
        )}
      </div>
    );
  }

  return (
    <div className="conv-root">
      <div className="conv-head">
        <div>
          <h1>{title}</h1>
          {subtitle ? <p>{subtitle}</p> : null}
        </div>
        <div className="conv-head__tools">
          {allowCreate && adapter.createTopic ? (
            <button type="button" className="conv-quiet" onClick={() => setComposing(true)}>
              <PlusIcon />
              New
            </button>
          ) : null}
          <ViewSwitch value={currentView} onChange={setView} />
        </div>
      </div>
      {load === "loading" ? (
        <div className="conv-loading" role="status" aria-live="polite">
          <Spinner />
          <span>Loading conversations</span>
        </div>
      ) : load === "error" ? (
        <ErrorState title="Could not load conversations" description={loadError} onRetry={() => void refreshList()} />
      ) : currentView === "board" ? (
        <TopicBoard topics={topics} labels={adapter.groupLabels} now={clock} hrefOf={(id) => `${hrefBase}${id}`} onOpen={setOpen} />
      ) : (
        <TopicList topics={topics} labels={adapter.groupLabels} now={clock} hrefOf={(id) => `${hrefBase}${id}`} onOpen={setOpen} />
      )}
      {composing && adapter.createTopic ? (
        <ComposeSheet
          onCancel={() => setComposing(false)}
          onSubmit={async (input) => {
            const created = await adapter.createTopic!(input);
            setComposing(false);
            await refreshList();
            if (created?.id) setOpen(created.id);
          }}
        />
      ) : null}
    </div>
  );
}

/** The optional side-panel controls: claim, reopen, hand over. Only shown when the adapter exposes them. */
export function TopicActions({ adapter, topic, onChanged }: { adapter: ConversationAdapter; topic: Topic; onChanged: () => void }) {
  const [target, setTarget] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const canClaim = !!adapter.claim && !topic.owner && topic.group !== "resolved";
  const canReopen = !!adapter.reopen && topic.group === "resolved";
  const canHandover = !!adapter.handover && topic.group !== "resolved";
  if (!canClaim && !canReopen && !canHandover) return null;

  const run = async (fn: () => Promise<void>) => {
    setError("");
    try {
      await fn();
      onChanged();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "That did not go through.");
    }
  };

  return (
    <section className="conv-actions" aria-label="Topic actions">
      <h2>Actions</h2>
      {canClaim ? (
        <InlineConfirm
          actionId={`claim:${topic.id}`}
          label="Claim"
          confirmLabel="Confirm claim"
          onConfirm={() => run(() => adapter.claim!(topic.id))}
        />
      ) : null}
      {canReopen ? (
        <InlineConfirm
          actionId={`reopen:${topic.id}`}
          label="Reopen"
          confirmLabel="Confirm reopen"
          onConfirm={() => run(() => adapter.reopen!(topic.id))}
        />
      ) : null}
      {canHandover ? (
        <form
          className="conv-handover"
          onSubmit={(e) => {
            e.preventDefault();
            const t = target.trim();
            if (!t) return;
            void run(() => adapter.handover!(topic.id, t, note.trim() || undefined)).then(() => {
              setTarget("");
              setNote("");
            });
          }}
        >
          <label className="ck-field__label" htmlFor={`handover-${topic.id}`}>
            Hand over to
          </label>
          <input
            id={`handover-${topic.id}`}
            className="ck-input"
            value={target}
            placeholder="Owner name"
            onChange={(e) => setTarget(e.target.value)}
          />
          <input
            className="ck-input"
            value={note}
            placeholder="Note (optional)"
            aria-label="Handover note"
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            type="submit"
            className="conv-btn"
            data-agent-confirm={`handover:${topic.id}`}
            disabled={!target.trim()}
          >
            Hand over
          </button>
        </form>
      ) : null}
      {error ? (
        <p className="conv-reply__error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function ComposeSheet({ onSubmit, onCancel }: { onSubmit: (input: CreateTopicInput) => Promise<void>; onCancel: () => void }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [waiting, setWaiting] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async () => {
    if (busy || !title.trim() || !body.trim()) return;
    setBusy(true);
    setError("");
    try {
      await onSubmit({ title: title.trim(), body: body.trim(), waitingFor: waiting.trim() || undefined });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Could not create the topic.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="conv-compose" role="dialog" aria-label="New conversation" aria-modal="true">
      <h2>New conversation</h2>
      <label className="ck-field__label" htmlFor="conv-compose-title">
        Title
      </label>
      <input id="conv-compose-title" className="ck-input" value={title} onChange={(e) => setTitle(e.target.value)} disabled={busy} autoFocus />
      <label className="ck-field__label" htmlFor="conv-compose-body">
        What is this about?
      </label>
      <textarea id="conv-compose-body" className="ck-input ck-textarea" value={body} onChange={(e) => setBody(e.target.value)} disabled={busy} />
      <label className="ck-field__label" htmlFor="conv-compose-waiting">
        Waiting for (optional)
      </label>
      <input id="conv-compose-waiting" className="ck-input" value={waiting} onChange={(e) => setWaiting(e.target.value)} disabled={busy} />
      {error ? (
        <p className="conv-reply__error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="conv-compose__bar">
        <button type="button" className="conv-btn" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="conv-btn conv-btn--primary" onClick={() => void submit()} disabled={busy || !title.trim() || !body.trim()}>
          {busy ? "Opening..." : "Open conversation"}
        </button>
      </div>
    </div>
  );
}
