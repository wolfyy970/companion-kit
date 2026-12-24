package access

import (
	"cmp"
	"fmt"
	"strings"
)

// Can is what each access lets its holder do in this app, in words that go
// after "You can" and before a full stop. An empty one is as the contract has
// it, which is true in every app.
type Can struct{ Read, Write, Owner, Report string }

func (c Can) filled() (Can, error) {
	c = Can{
		Read:   cmp.Or(c.Read, "see everything and change nothing"),
		Write:  cmp.Or(c.Write, "see everything, and change only what belongs to your project"),
		Owner:  cmp.Or(c.Owner, "see and change everything, and make and remove keys"),
		Report: cmp.Or(c.Report, "send readings about that one thing, and see nothing"),
	}
	for _, words := range []string{c.Read, c.Write, c.Owner, c.Report} {
		if words != oneLine(words) || strings.HasSuffix(words, ".") {
			return Can{}, fmt.Errorf("access: %q has to go after \"You can\" and before a full stop, on one line", words)
		}
	}
	return c, nil
}

// registerExample is what a registration looks like, to copy.
const registerExample = `{"apps": ["shop"], "agent": "jms-reliability", "runs_in": "Flow, JMS Main"}`

// Says tells whoever holds a key what they have, in one line: which access, as
// whom and for what, what they may do with it and whom to ask for more. An agent
// is told it before anything else, so that it knows without trying: that it has
// to register first, or that there is a new key.
func (s *Store) Says(k Key) string {
	says := s.has(k)
	if k.ReplacedAt != nil && k.StopsAt != nil {
		says += fmt.Sprintf(" The owner made a new key on %s, and this one stops on %s. Ask the owner for the new one once, %s.", day(*k.ReplacedAt), day(*k.StopsAt), askForIt)
	}
	return says
}

func (s *Store) has(k Key) string {
	const more = " Ask the owner if you need more."
	says := fmt.Sprintf("You have %s access to %s", strings.ToUpper(k.Access), s.cfg.App)
	if k.Access == "" {
		says = "You have access to " + s.cfg.App
	}
	can := map[string]string{Read: s.cfg.Can.Read, Write: s.cfg.Can.Write}[k.Access]
	switch {
	case k.Unregistered():
		says += ", but first you have to register, so that the owner sees who is there: send PUT /v1/me, or call the tool register, with " + registerExample + "."
		if k.strayID {
			// Or it would register again and again, and go on sending the one it has.
			says += " The " + AgentHeader + " you send is not one of this key's. Registering gives you another: put that in its place in the settings of your connection."
		}
		return says
	case k.Shared:
		return says + ", as " + oneLine(k.Holder) + ", for " + s.allCalled(k.Apps) + ". You can " + can + "." + more + " If that isn't you, register under your own name."
	case k.Access == Owner:
		return says + ". You can " + s.cfg.Can.Owner + "."
	case k.Access == Report && k.Subject != "":
		return says + ", only for " + oneLine(k.Subject) + ". You can " + s.cfg.Can.Report + "." + more
	case k.Access == Write && k.Project != "":
		return says + ", for the project " + s.called(k.Project) + ". You can " + can + "." + more
	case k.Access == Read:
		if k.Project != "" {
			says += ", for the project " + s.called(k.Project)
		}
		return says + ". You can " + can + "." + more
	}
	// An older key that the words above are not true of: only the app knows
	// what it can do, and has said so.
	before := strings.TrimSuffix(cmp.Or(oneLine(k.Can), "what it could before"), ".")
	return says + ", with an older key. What it can do: " + before + "." + more
}

// called is a project's name, or its id when there is no other to be had.
func (s *Store) called(id string) string {
	p, err := FindProject(s.db, id)
	if err != nil {
		return id
	}
	return oneLine(p.Name)
}

func (s *Store) allCalled(ids []string) string {
	names := make([]string, len(ids))
	for i, id := range ids {
		names[i] = s.called(id)
	}
	if last := len(names) - 1; last > 0 {
		return strings.Join(names[:last], ", ") + " and " + names[last]
	}
	return names[0]
}

// oneLine leaves out what can't be seen. A project from before this keeps
// whatever name it had.
func oneLine(text string) string {
	return strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		if visible(r) || shapes(r) {
			return r
		}
		return ' '
	}, text)), " ")
}

// Needs is what a refused call says: the access it takes, and then what the
// caller has, which is the line Says gives.
func Needs(what, access, says string) string {
	return what + " needs " + strings.ToUpper(access) + " access. " + says
}

// NotAllowed refuses a call that takes more than k has. It is an ErrNotAllowed,
// with words that are for the caller to read. An agent that has not registered is
// told how to, whatever it tried.
func (s *Store) NotAllowed(k Key, needs string) error {
	if k.Unregistered() {
		return &notAllowedError{s.Says(k)}
	}
	return &notAllowedError{Needs("This", needs, s.Says(k))}
}

type notAllowedError struct{ text string }

func (e *notAllowedError) Error() string        { return e.text }
func (e *notAllowedError) Is(target error) bool { return target == ErrNotAllowed }
