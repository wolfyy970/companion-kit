import type { Topic, Touch, Who } from "./types.js";
import { ComputerDesk01Icon, UserIcon } from "@hugeicons/core-free-icons";
import { Icon } from "../primitives/Icon.js";
import { parseWhen } from "../time.js";
import { hueOf, initialsFor } from "./words.js";

/** Initials for every agent on a screen, worked out together so look-alike names differ. */
export type Initials = ReadonlyMap<string, string>;

export function initialsOf(topics: readonly Topic[]): Initials {
  const names: string[] = [];
  const add = (who?: Who) => {
    if (who?.kind === "agent") names.push(who.name);
  };
  for (const t of topics) {
    add(t.owner);
    add(t.settledBy);
    t.people.forEach(add);
    for (const item of t.items ?? []) if (item.type === "message") add(item.by);
  }
  return initialsFor(names);
}

/** Someone's mark. It is decorative: the name is written beside it or in its tooltip. */
export function Avatar({ who, initials, large }: { who: Who; initials: Initials; large?: boolean }) {
  return (
    <span
      className={large ? "conv-av conv-av--lg" : "conv-av"}
      data-kind={who.kind}
      data-hue={who.kind === "agent" ? hueOf(who.name) : undefined}
      title={who.name}
      aria-hidden="true"
    >
      {who.kind === "system" ? (
        <Icon icon={ComputerDesk01Icon} size={large ? 14 : 12} />
      ) : who.kind === "person" ? (
        <Icon icon={UserIcon} size={large ? 14 : 12} />
      ) : (
        initials.get(who.name)
      )}
    </span>
  );
}

const MARKS_SHOWN = 3;

/** Who touched the topic: the latest few, oldest of them first, and how many more there were. */
export function TouchMarks({ people, initials }: { people: readonly Touch[]; initials: Initials }) {
  const latest = byPerson(people);
  const shown = latest.slice(0, MARKS_SHOWN).reverse();
  const more = latest.length - shown.length;
  return (
    <span className="conv-touched">
      {more > 0 && (
        <span className="conv-more" title={latest.slice(MARKS_SHOWN).map((p) => p.last.name).join(", ")}>
          +{more}
        </span>
      )}
      {shown.map((p) => (
        <Avatar key={p.last.name} who={p.last} initials={initials} />
      ))}
    </span>
  );
}

/** One entry per person, the one who acted last first. */
export function byPerson(people: readonly Touch[]): Array<{ last: Touch; count: number }> {
  const seen = new Map<string, { last: Touch; count: number }>();
  for (const touch of people) {
    const entry = seen.get(touch.name);
    if (!entry) seen.set(touch.name, { last: touch, count: 1 });
    else {
      entry.count++;
      if (parseWhen(touch.at) >= parseWhen(entry.last.at)) entry.last = touch;
    }
  }
  return [...seen.values()].sort((a, b) => parseWhen(b.last.at) - parseWhen(a.last.at));
}

/** Said where the owner's name would be, while nobody has it. */
export const nobodyYet = (topic: Topic) => (topic.waitingFor ? `Waiting for ${topic.waitingFor}` : "Nobody yet");

/** Who has it, or how it was settled: the words at the foot of a card and in the list. */
export function OwnerWords({ topic, initials }: { topic: Topic; initials: Initials }) {
  if (topic.group === "resolved") {
    return topic.settledBy ? (
      <span>
        {topic.settledBy.prefix} <b>{topic.settledBy.name}</b>
      </span>
    ) : null;
  }
  if (!topic.owner) return <span className="conv-none">{nobodyYet(topic)}</span>;
  return (
    <span className="conv-own">
      <Avatar who={topic.owner} initials={initials} />
      <b>{topic.owner.name}</b>
    </span>
  );
}
