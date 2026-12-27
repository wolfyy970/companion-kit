import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../primitives/Button.js";
import { Field, Input } from "../primitives/Input.js";
import type { AccessProject } from "./Agents.js";

// Only a contract id goes into the prompt, never a project's free-form name.
export function validProjectId(id: string): boolean {
  return typeof id === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id);
}

function suggestedId(name: string): string {
  return name.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, "-").slice(0, 64).replace(/^-|-$/g, "");
}

interface ReadProjectProps {
  projects: readonly AccessProject[];
  selected: string;
  onSelect: (id: string) => void;
  onCreate: (project: AccessProject) => Promise<void>;
  disabled: boolean;
  busy: boolean;
}

/** The owner can add a project that an agent with the read key can't add for itself. */
export function ReadProject({ projects, selected, onSelect, onCreate, disabled, busy }: ReadProjectProps) {
  const field = useId();
  const select = useRef<HTMLSelectElement>(null);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [customId, setCustomId] = useState<string>();
  const returnFocus = useRef(false);
  const [wrong, setWrong] = useState<{ field?: "name" | "id"; text: string }>();
  const id = customId ?? suggestedId(name);

  useEffect(() => {
    if (!editing && returnFocus.current) {
      returnFocus.current = false;
      select.current?.focus();
    }
  }, [editing]);

  function close() {
    returnFocus.current = true;
    setEditing(false);
    setName("");
    setCustomId(undefined);
    setWrong(undefined);
  }

  async function create() {
    if (disabled || busy) return;
    const project = { id: id.trim(), name: name.trim() };
    if (!project.name || [...project.name].length > 80) {
      return setWrong({ field: "name", text: "Enter a project name of 1 to 80 characters." });
    }
    if (!validProjectId(project.id)) {
      return setWrong({ field: "id", text: "Use 1 to 64 lowercase letters, digits, dots, hyphens or underscores for the ID. Start with a letter or digit." });
    }
    if (projects.some((p) => p.id === project.id)) {
      return setWrong({ field: "id", text: "That ID is already in the list. Choose the project or use another ID." });
    }
    try {
      await onCreate(project);
      close();
    } catch (err) {
      setWrong({ text: err instanceof Error && err.message ? err.message : "The project couldn't be created. Try again." });
    }
  }

  const invalid = (which: "name" | "id") => wrong?.field === which ? { invalid: true, "aria-describedby": `${field}-error` } : {};
  return (
    <div className="ck-agents__step">
      <div className="ck-agents__access">
        <label className="ck-filter">
          <span className="ck-filter__label">Project</span>
          <select className="ck-input ck-select" ref={select} value={selected} disabled={disabled || editing} onChange={(e) => onSelect(e.target.value)}>
            <option value="">Let the agent choose</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.id})</option>)}
          </select>
        </label>
        {!editing && <Button variant="quiet" size="sm" disabled={disabled} onClick={() => setEditing(true)}>New project</Button>}
      </div>
      {editing ? (
        <form
          className="ck-agents__project"
          aria-label="New project"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
          onChange={() => setWrong(undefined)}
        >
          <Field label="Project name" htmlFor={field}>
            <Input id={field} autoFocus {...invalid("name")} value={name} disabled={disabled || busy} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Project ID" htmlFor={`${field}-id`}>
            <Input id={`${field}-id`} mono autoCapitalize="none" spellCheck={false} {...invalid("id")} value={id} disabled={disabled || busy} onChange={(e) => setCustomId(e.target.value)} />
          </Field>
          {wrong ? <p id={`${field}-error`} className="ck-field__error" role="alert">{wrong.text}</p> : null}
          <div className="ck-agents__access">
            <Button type="submit" size="sm" disabled={disabled} pending={busy}>Create project</Button>
            <Button variant="quiet" size="sm" disabled={busy} onClick={close}>Cancel</Button>
          </div>
        </form>
      ) : (
        <p className="ck-agents__note">This tells the agent which project to register for. It doesn't limit read access.</p>
      )}
    </div>
  );
}
