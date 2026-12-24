import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { RichText, tokenize } from "../src/conversation/RichText";
import {
  ConversationBoard,
  TopicActions,
  TopicBoard,
  TopicList,
  TopicPage,
  ViewSwitch,
  ago,
  at,
  clock,
  createConversationAdapter,
  dayDivider,
  dayLabel,
  fullStamp,
  hueOf,
  initials,
  initialsFor,
  localDay,
  parseWhen,
  type ConversationAdapter,
  type MessageItem,
  type Topic,
  type Who,
} from "../src/conversation/index";

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, "..", "src");

function local(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): number {
  return new Date(y, mo - 1, d, h, mi, s).getTime();
}

describe("words (time)", () => {
  it("parses Z, offsets and a bare UTC stamp", () => {
    expect(parseWhen("2026-12-22T17:05:00Z")).toBe(Date.UTC(2026, 11, 22, 17, 5, 0));
    expect(parseWhen("2026-12-22T12:05:00-05:00")).toBe(Date.UTC(2026, 11, 22, 17, 5, 0));
    expect(parseWhen("2026-12-22 17:05:00")).toBe(Date.UTC(2026, 11, 22, 17, 5, 0));
    expect(Number.isNaN(parseWhen("not a time"))).toBe(true);
    expect(Number.isNaN(parseWhen(""))).toBe(true);
  });

  it("formats the clock and relative words", () => {
    const now = local(2026, 12, 22, 12, 5);
    expect(clock(local(2026, 12, 22, 0, 3))).toBe("12:03 AM");
    expect(clock(local(2026, 12, 22, 13, 3))).toBe("1:03 PM");
    expect(ago(now - 10 * 1000, now)).toBe("just now");
    expect(ago(now - 15 * 60000, now)).toBe("15 min ago");
    expect(ago(now - 5 * 3600000, now)).toBe("5 h ago");
    expect(ago(local(2026, 12, 21, 20, 10), now)).toBe("yesterday");
    expect(ago(local(2026, 12, 20, 9, 0), now)).toBe("Dec 20");
    expect(ago(local(2025, 12, 20, 9, 0), now)).toBe("Dec 20, 2025");
    expect(ago(now + 5 * 60000, now)).toBe("just now");
  });

  it("labels times, days and tooltips", () => {
    const now = local(2026, 12, 22, 12, 5);
    expect(at(local(2026, 12, 22, 11, 34), now)).toBe("11:34 AM");
    expect(at(local(2026, 12, 21, 13, 3), now)).toBe("1:03 PM yesterday");
    expect(at(local(2026, 12, 23, 14, 40), now)).toBe("2:40 PM tomorrow");
    expect(at(local(2026, 12, 20, 19, 22), now)).toBe("7:22 PM Dec 20");
    expect(dayLabel(local(2026, 12, 22, 8, 0), now)).toBe("Today");
    expect(dayLabel(local(2026, 12, 21, 23, 59), now)).toBe("Yesterday");
    expect(dayDivider(local(2026, 12, 20, 8, 0), now)).toBe("Sun, Dec 20");
    expect(fullStamp(local(2026, 12, 22, 11, 34))).toBe("Dec 22, 2026, 11:34 AM");
    expect(localDay(local(2026, 12, 21, 23, 59)) + 1).toBe(localDay(local(2026, 12, 22, 0, 0)));
  });
});

describe("words (names and hues)", () => {
  it("tells look-alike names apart", () => {
    expect(initials("team-indigo")).toBe("TI");
    expect(initials("team-alpha builder", ["TA"])).toBe("TAB");
    const set = initialsFor(["team-alpha lead", "team-alpha builder", "team-alpha liker"]);
    expect(new Set(set.values()).size).toBe(3);
    expect(initialsFor([]).size).toBe(0);
  });

  it("gives every name a steady hue the stylesheet defines", () => {
    const css = readFileSync(join(src, "conversation", "conversation.css"), "utf8");
    for (const name of ["team-alpha", "team-beta", "a", "", "someone with a long name"]) {
      expect(hueOf(name)).toBe(hueOf(name));
      expect(css).toContain(`[data-hue="${hueOf(name)}"]`);
    }
  });
});

const NOW = new Date("2026-12-22T17:05:00Z");
const LABELS = { first: "Needs you", working: "Agents on it", resolved: "Recently resolved" };
const APP: Who = { name: "The app", kind: "system" };
const LEAD: Who = { name: "team-alpha lead", kind: "agent" };
const HTML = `<img src=x onerror="bad()"> & <script>bad()</script>`;

const waiting: Topic = {
  id: "net",
  title: "Alpha's network is slow",
  gist: "Two checks in a row failed.",
  group: "first",
  owner: LEAD,
  ask: "Swap the cable.",
  people: [
    { ...APP, action: "opened it", at: "2026-12-22T09:00:00Z" },
    { ...LEAD, action: "picked it up", at: "2026-12-22T16:34:00Z" },
    { name: "team-alpha builder", kind: "agent", action: "wrote", at: "2026-12-22T16:35:00Z" },
    { ...LEAD, action: "asked you", at: "2026-12-22T16:36:00Z" },
    { name: "team-beta", kind: "agent", action: "wrote", at: "2026-12-22T10:00:00Z" },
  ],
  lastAt: "2026-12-22T16:36:00Z",
};
const settled: Topic = {
  id: "blip",
  title: "Beta failed once",
  gist: "It cleared by itself.",
  group: "resolved",
  settledBy: { ...APP, prefix: "Settled by" },
  people: [{ ...APP, action: "settled it", at: "2026-12-22T14:00:00Z" }],
  lastAt: "2026-12-22T14:00:00Z",
};
const nobody: Topic = { ...waiting, id: "alone", title: "Gamma has never reported", owner: undefined, ask: undefined, people: [] };

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const none = () => undefined;
const lists = { labels: LABELS, now: NOW, hrefOf: (id: string) => `/topic/${id}`, onOpen: none };

describe("the board and the list", () => {
  for (const [name, View] of [["board", TopicBoard], ["list", TopicList]] as const) {
    const html = renderToStaticMarkup(<View {...lists} topics={[waiting, nobody, settled]} />);

    it(`${name}: three named groups in order with counts and an empty one saying so`, () => {
      expect(text(html)).toMatch(/Needs you2.*Agents on it0Nothing here right now.*Recently resolved1/s);
    });

    it(`${name}: a topic is a link with its ask, owner, touched marks and time`, () => {
      const row = html.slice(html.indexOf('href="/topic/net"'), html.indexOf('href="/topic/alone"'));
      expect(text(row)).toContain("Swap the cable.");
      expect(text(row)).not.toContain("Two checks in a row failed.");
      expect(text(row)).toContain("team-alpha lead");
      expect(text(row)).toContain("29 min ago");
      expect(text(row)).toContain("+1");
      expect(row).toContain('title="The app"');
    });

    it(`${name}: says nobody has it, and who settled a resolved one`, () => {
      expect(text(html)).toContain("Nobody yet");
      expect(text(html)).toContain("Settled by The app");
    });
  }

  it("tells two names that start alike apart", () => {
    const marks = [...renderToStaticMarkup(<TopicBoard {...lists} topics={[waiting]} />).matchAll(/data-hue="\d"[^>]*>([^<]+)</g)].map((m) => m[1]);
    expect(new Set(marks).size).toBe(3);
  });

  it("never turns a title, gist or name into markup, and carries no inline styles", () => {
    const html = renderToStaticMarkup(<TopicBoard {...lists} topics={[{ ...waiting, title: HTML, ask: HTML, owner: { name: HTML, kind: "agent" } }]} />);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(renderToStaticMarkup(<TopicBoard {...lists} topics={[waiting, settled]} />)).not.toContain("style=");
  });

  it("the switch says which view is on", () => {
    expect(renderToStaticMarkup(<ViewSwitch value="list" onChange={none} />)).toMatch(/aria-pressed="false">Board<.*aria-pressed="true">List</);
  });
});

describe("one topic", () => {
  const says = (body: string, more: Partial<MessageItem> = {}): MessageItem => ({ type: "message", by: LEAD, at: "2026-12-22T16:34:00Z", text: body, ...more });
  const page = (topic: Partial<Topic>, more: Partial<Parameters<typeof TopicPage>[0]> = {}) =>
    renderToStaticMarkup(
      <TopicPage
        topic={{ ...waiting, ...topic }}
        labels={LABELS}
        now={NOW}
        back={{ label: "Now", href: "/now", onBack: none }}
        viewer={{ name: "You", kind: "person" }}
        onReply={async () => undefined}
        onResolve={async () => undefined}
        {...more}
      />,
    );

  it("shows the conversation in order under its days with the ask marked once", () => {
    const html = text(
      page({
        items: [
          { type: "event", ev: "opened", at: "2026-12-21T17:00:00Z", by: "The app", text: "opened this" },
          says("It came up slow."),
          says("Swap the cable.", { ask: true }),
        ],
      }),
    );
    expect(html).toMatch(/Yesterday.*The app opened this.*Today.*It came up slow\..*team-alpha lead asks you to.*Swap the cable\./s);
    expect(html.split("Swap the cable.").length).toBe(2);
  });

  it("lists who touched it, latest first, one row each", () => {
    const side = text(page({}).split("Who touched it")[1]);
    expect(side).toMatch(/team-alpha lead\s*asked you2 updates.*team-alpha builder.*team-beta.*The app/s);
  });

  it("offers only what the app allows", () => {
    expect(page({})).toMatch(/>Resolve<.*disabled="">Reply</s);
    expect(page({}, { onResolve: undefined })).not.toContain(">Resolve<");
    expect(page({ group: "resolved", settledBy: { ...APP, prefix: "Settled by" } }, { onReply: undefined, onResolve: undefined })).not.toContain("<textarea");
  });

  it("keeps every word of a long message, folded until asked for", () => {
    const html = page({ items: [says("The short of it.", { rest: ["Second part.", "Third part."] })] });
    expect(html).toContain("Show the rest");
    expect(html).toMatch(/<p hidden="">Second part\.<\/p><p hidden="">Third part\.<\/p>/);
  });

  it("never turns a message into markup", () => {
    const html = page({ items: [says(HTML)], owner: { name: HTML, kind: "agent", note: HTML }, raw: HTML });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script");
    expect(text(html)).toContain(HTML);
  });
});

describe("message text", () => {
  it("keeps line breaks, shows code and web links, and nothing else", () => {
    const html = renderToStaticMarkup(<RichText text={"one\ntwo `du -sk` https://example.test/a?x=1. javascript:alert(1)"} />);
    expect(html).toContain("one<br/>two");
    expect(html).toContain("<code>du -sk</code>");
    expect(html).toContain('<a class="conv-link" href="https://example.test/a?x=1" target="_blank" rel="noopener noreferrer">');
    expect(html).not.toContain('href="javascript');
  });

  it("loses no character", () => {
    const input = `a \`b\` c http://x.test d ${"word ".repeat(500)}`;
    expect(tokenize(input).map((t) => (t.kind === "code" ? `\`${t.text}\`` : t.text)).join("")).toBe(input);
  });
});

describe("ConversationAdapter", () => {
  const adapter: ConversationAdapter = {
    groupLabels: LABELS,
    listTopics: async () => [waiting, settled],
    getTopic: async (id) => (id === "net" ? waiting : settled),
    createTopic: async (input) => ({ ...nobody, id: "new", title: input.title, group: "first" }),
    reply: async () => undefined,
    resolve: async () => undefined,
    claim: async () => undefined,
    reopen: async () => undefined,
    handover: async () => undefined,
    subscribe: () => () => undefined,
  };

  it("keeps the optional capabilities as the host supplied them", () => {
    const a = createConversationAdapter(adapter);
    expect(typeof a.createTopic).toBe("function");
    expect(typeof a.reopen).toBe("function");
    expect(typeof a.handover).toBe("function");
    expect(typeof a.subscribe).toBe("function");
    const bare = createConversationAdapter({ groupLabels: LABELS, listTopics: async () => [], getTopic: async () => waiting });
    expect(bare.createTopic).toBeUndefined();
    expect(bare.reopen).toBeUndefined();
    expect(bare.handover).toBeUndefined();
    expect(bare.subscribe).toBeUndefined();
  });

  it("TopicActions offers claim, reopen and handover only when the adapter has them", () => {
    const withAll = renderToStaticMarkup(<TopicActions adapter={adapter} topic={{ ...waiting, owner: undefined, group: "working" }} onChanged={none} />);
    expect(text(withAll)).toContain("Actions");
    expect(text(withAll)).toContain("Claim");
    expect(text(withAll)).toContain("Hand over to");
    const reopened = renderToStaticMarkup(<TopicActions adapter={adapter} topic={settled} onChanged={none} />);
    expect(text(reopened)).toContain("Reopen");
    const noneAdapter = createConversationAdapter({ groupLabels: LABELS, listTopics: async () => [], getTopic: async () => waiting });
    expect(renderToStaticMarkup(<TopicActions adapter={noneAdapter} topic={waiting} onChanged={none} />)).toBe("");
  });

  it("TopicActions marks the handover submit with data-agent-confirm", () => {
    const withHandover = renderToStaticMarkup(
      <TopicActions adapter={adapter} topic={{ ...waiting, owner: undefined, group: "working" }} onChanged={none} />,
    );
    expect(withHandover).toContain(`data-agent-confirm="handover:${waiting.id}"`);
    // Claim is a two-tap InlineConfirm; its armed pill is where the agent confirm id lives.
    expect(withHandover).toContain("Claim");
    const reopened = renderToStaticMarkup(<TopicActions adapter={adapter} topic={settled} onChanged={none} />);
    expect(reopened).toContain("Reopen");
    // A resolved topic has no handover form, so no handover action id.
    expect(reopened).not.toContain("handover:");
  });

  it("ConversationBoard renders the loading shell on first paint (server)", () => {
    const html = renderToStaticMarkup(<ConversationBoard adapter={adapter} viewer={{ name: "You", kind: "person" }} now={NOW} title="Conversations" />);
    expect(html).toContain("conv-root");
    expect(text(html)).toContain("Conversations");
    expect(text(html)).toContain("Loading conversations");
  });

  it("ConversationBoard opens a topic page when initialTopicId is set", () => {
    const html = renderToStaticMarkup(<ConversationBoard adapter={adapter} viewer={{ name: "You", kind: "person" }} now={NOW} initialTopicId="net" />);
    expect(text(html)).toContain("Opening conversation");
  });
});
