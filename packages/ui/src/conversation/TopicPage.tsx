import { Fragment, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { ConversationItem, EventItem, GroupLabels, MessageItem, Topic, Who } from "./types.js";
import { BackIcon, CheckIcon } from "./icons.js";
import { Avatar, byPerson, initialsOf, nobodyYet, type Initials } from "./people.js";
import { RichText } from "./RichText.js";
import { at, dayDivider, fullStamp, localDay, parseWhen } from "./words.js";

export interface TopicPageProps {
  topic: Topic;
  labels: GroupLabels;
  now: Date;
  back: { label: string; href: string; onBack: () => void };
  /** Who the reply box writes as. */
  viewer: Who;
  /** Send a reply. Without it there is no Reply button. */
  onReply?: (text: string) => Promise<void>;
  /** Settle the topic, with whatever was typed as the closing words. Without it there is no Resolve button. */
  onResolve?: (text: string) => Promise<void>;
  /** The app's own controls for this topic, in the side panel. */
  children?: ReactNode;
}

/** One topic: its conversation on the left, who has it and who touched it on the right. */
export function TopicPage(props: TopicPageProps) {
  const { topic, now, back } = props;
  const initials = useMemo(() => initialsOf([topic]), [topic]);
  return (
    <div className="conv-topic">
      <div className="conv-topic__main">
        <a
          className="conv-crumb"
          href={back.href}
          onClick={(e) => {
            e.preventDefault();
            back.onBack();
          }}
        >
          <BackIcon />
          {back.label}
        </a>
        <h1 className="conv-topic__title">{topic.title}</h1>
        <p className="conv-topic__state">
          <span className="conv-pill" data-group={topic.group}>
            {topic.group === "resolved" ? "Resolved" : props.labels[topic.group]}
          </span>
          {topic.meta}
        </p>
        <Thread items={topic.items ?? []} now={now} initials={initials} />
        {topic.status && (
          <p className="conv-status" data-tone={topic.status.tone} role="status">
            {topic.status.who ? <Avatar who={topic.status.who} initials={initials} /> : <span className="conv-status__mark" aria-hidden="true" />}
            <span>
              {topic.status.who && <b>{topic.status.who.name} </b>}
              {topic.status.text}
            </span>
          </p>
        )}
        {(props.onReply || props.onResolve) && <ReplyBox key={topic.id} {...props} initials={initials} />}
      </div>
      <SidePanel topic={topic} now={now} initials={initials}>
        {props.children}
      </SidePanel>
    </div>
  );
}

function Time({ iso, now }: { iso: string; now: Date }) {
  const ms = parseWhen(iso);
  return (
    <time dateTime={iso} title={fullStamp(ms)}>
      {at(ms, now.getTime())}
    </time>
  );
}

// ---------- the conversation ----------

/** How near the end still counts as reading the newest message, in pixels. */
const AT_END = 24;

function Thread({ items, now, initials }: { items: ConversationItem[]; now: Date; initials: Initials }) {
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  // Opens at the newest message and follows new ones, unless the reader has scrolled up to read.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [items.length]);

  return (
    <div
      ref={scroller}
      className="conv-thread"
      role="log"
      aria-label="Conversation"
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END;
      }}
    >
      {items.map((item, i) => {
        const day = localDay(parseWhen(item.at));
        const prev = i > 0 ? items[i - 1] : undefined;
        const newDay = i === 0 || (prev !== undefined && day !== localDay(parseWhen(prev.at)));
        return (
          <Fragment key={i}>
            {newDay && <h2 className="conv-day">{dayDivider(parseWhen(item.at), now.getTime())}</h2>}
            {item.type === "event" ? <EventRow event={item} now={now} /> : <MessageRow message={item} now={now} initials={initials} />}
          </Fragment>
        );
      })}
    </div>
  );
}

function EventRow({ event, now }: { event: EventItem; now: Date }) {
  return (
    <p className="conv-event" data-ev={event.ev}>
      <span className="conv-event__words">
        {event.ev === "resolved" ? <CheckIcon /> : <span className="conv-event__mark" aria-hidden="true" />}
        <span>
          {event.by && <b>{event.by} </b>}
          {event.text}
        </span>
        <Time iso={event.at} now={now} />
      </span>
    </p>
  );
}

function MessageRow({ message, now, initials }: { message: MessageItem; now: Date; initials: Initials }) {
  const [open, setOpen] = useState(false);
  const rest = message.rest ?? [];
  return (
    <article className="conv-msg" data-ask={message.ask || undefined}>
      <header className="conv-msg__meta">
        {message.ask ? (
          <span className="conv-msg__ask">{message.by.name} asks you to</span>
        ) : (
          <>
            <Avatar who={message.by} initials={initials} large />
            <b>{message.by.name}</b>
          </>
        )}
        <Time iso={message.at} now={now} />
      </header>
      <div className="conv-msg__text">
        <p>
          <RichText text={message.text} />
        </p>
        {rest.map((block, i) => (
          <p key={i} hidden={!open}>
            <RichText text={block} />
          </p>
        ))}
        {rest.length > 0 && (
          <button type="button" className="conv-msg__more" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Show less" : "Show the rest"}
          </button>
        )}
      </div>
    </article>
  );
}

// ---------- the reply box ----------

const BOX_MIN = 44;
const BOX_MAX = 320;

function ReplyBox({ topic, viewer, onReply, onResolve, initials }: TopicPageProps & { initials: Initials }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"reply" | "resolve" | null>(null);
  const [error, setError] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);

  // The box grows with what is typed.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, BOX_MIN), BOX_MAX)}px`;
  }, [text]);

  const words = text.trim();
  const send = async (kind: "reply" | "resolve") => {
    const action = kind === "reply" ? onReply : onResolve;
    if (!action || busy || (kind === "reply" && !words)) return;
    setBusy(kind);
    setError("");
    try {
      await action(words);
      setText("");
    } catch (err) {
      // What was typed stays in the box.
      setError(err instanceof Error && err.message ? err.message : "That did not go through. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const label = `Reply to ${topic.title}`;
  return (
    <div className="conv-reply">
      <textarea
        ref={box}
        rows={2}
        value={text}
        placeholder={label}
        aria-label={label}
        disabled={busy !== null}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e: KeyboardEvent) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send("reply");
          }
        }}
      />
      {error && (
        <p className="conv-reply__error" role="alert">
          {error}
        </p>
      )}
      <div className="conv-reply__bar">
        <span className="conv-reply__as">
          <Avatar who={viewer} initials={initials} />
          as {viewer.name}
        </span>
        {onResolve && (
          <button type="button" className="conv-btn" disabled={busy !== null} onClick={() => void send("resolve")}>
            {busy === "resolve" ? "Resolving..." : "Resolve"}
          </button>
        )}
        {onReply && (
          <button type="button" className="conv-btn conv-btn--primary" disabled={busy !== null || !words} onClick={() => void send("reply")}>
            {busy === "reply" ? "Sending..." : "Reply"}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------- the side panel ----------

function SidePanel({ topic, now, initials, children }: { topic: Topic; now: Date; initials: Initials; children?: ReactNode }) {
  const owner = topic.group === "resolved" ? topic.settledBy : topic.owner;
  const people = byPerson(topic.people);
  return (
    <aside className="conv-side" aria-label="About this topic">
      <section>
        <h2>{topic.group === "resolved" ? topic.settledBy?.prefix ?? "Resolved" : "Owner"}</h2>
        {owner ? (
          <div className="conv-owner">
            <Avatar who={owner} initials={initials} large />
            <div>
              <b>{owner.name}</b>
              {"note" in owner && owner.note && <span>{owner.note}</span>}
            </div>
          </div>
        ) : (
          <p className="conv-none">{nobodyYet(topic)}</p>
        )}
      </section>
      {people.length > 0 && (
        <section>
          <h2>Who touched it</h2>
          <ul className="conv-people">
            {people.map(({ last, count }) => (
              <li key={last.name}>
                <Avatar who={last} initials={initials} />
                <span className="conv-people__what">
                  <b>{last.name}</b>
                  <span>{last.action}</span>
                  {count > 1 && <small>{count} updates</small>}
                </span>
                <Time iso={last.at} now={now} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {children}
      {topic.raw && (
        <details className="conv-raw">
          <summary>Raw reading</summary>
          <code>{topic.raw}</code>
        </details>
      )}
    </aside>
  );
}
