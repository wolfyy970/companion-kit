import { useMemo } from "react";
import { GROUPS, type GroupLabels, type Topic } from "./types.js";
import { initialsOf, OwnerWords, TouchMarks } from "./people.js";
import { ago, fullStamp, parseWhen } from "./words.js";

export interface TopicsProps {
  /** In the order they should be shown. */
  topics: readonly Topic[];
  labels: GroupLabels;
  now: Date;
  /** The address of a topic, so a card is a real link. */
  hrefOf: (id: string) => string;
  onOpen: (id: string) => void;
}

/** The board: three columns, one per group. */
export function TopicBoard(props: TopicsProps) {
  return <Groups {...props} view="board" />;
}

/** The list: the same three groups down one page, on one grid so their columns line up. */
export function TopicList(props: TopicsProps) {
  return <Groups {...props} view="list" />;
}

function Groups({ topics, labels, now, hrefOf, onOpen, view }: TopicsProps & { view: "board" | "list" }) {
  const initials = useMemo(() => initialsOf(topics), [topics]);
  return (
    <div className={`conv-${view}`}>
      {GROUPS.map((group) => {
        const mine = topics.filter((t) => t.group === group);
        return (
          <section key={group} className="conv-group" data-group={group} data-empty={mine.length === 0 || undefined} aria-labelledby={`conv-${group}`}>
            <h2 id={`conv-${group}`} className="conv-group__name">
              <span className="conv-mark" aria-hidden="true" />
              {labels[group]}
              <span className="conv-num">{mine.length}</span>
            </h2>
            {mine.length === 0 ? (
              <p className="conv-calm">Nothing here right now</p>
            ) : (
              <div className="conv-items">
                {mine.map((t) => (
                  <a
                    key={t.id}
                    className="conv-item"
                    href={hrefOf(t.id)}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                      e.preventDefault();
                      onOpen(t.id);
                    }}
                  >
                    <span className="conv-item__main">
                      <span className="conv-item__title">{t.title}</span>
                      {t.ask ? <span className="conv-item__ask">{t.ask}</span> : t.gist ? <span className="conv-item__gist">{t.gist}</span> : null}
                    </span>
                    <span className="conv-item__who">
                      <OwnerWords topic={t} initials={initials} />
                    </span>
                    <TouchMarks people={t.people} initials={initials} />
                    <time className="conv-item__when" dateTime={t.lastAt} title={fullStamp(parseWhen(t.lastAt))}>
                      {ago(parseWhen(t.lastAt), now.getTime())}
                    </time>
                  </a>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
