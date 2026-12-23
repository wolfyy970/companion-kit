export type ConversationView = "board" | "list";

const VIEWS: ReadonlyArray<{ view: ConversationView; label: string }> = [
  { view: "board", label: "Board" },
  { view: "list", label: "List" },
];

/** Board | List. */
export function ViewSwitch({ value, onChange }: { value: ConversationView; onChange: (view: ConversationView) => void }) {
  return (
    <div className="conv-seg" role="group" aria-label="View">
      {VIEWS.map(({ view, label }) => (
        <button key={view} type="button" className="conv-seg__item" aria-pressed={value === view} onClick={() => onChange(view)}>
          {label}
        </button>
      ))}
    </div>
  );
}
