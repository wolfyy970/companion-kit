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

// Says tells whoever holds a key what they have, in one line: which access, for
// which project, what they may do with it and whom to ask for more. An agent is
// told it before anything else, so that it knows without trying.
func (s *Store) Says(k Key) string {
	const more = " Ask the owner if you need more."
	says := fmt.Sprintf("You have %s access to %s", strings.ToUpper(k.Access), s.cfg.App)
	if k.Access == "" {
		says = "You have access to " + s.cfg.App
	}
	switch {
	case k.Access == Owner:
		return says + ". You can " + s.cfg.Can.Owner + "."
	case k.Access == Report && k.Subject != "":
		return says + ", only for " + oneLine(k.Subject) + ". You can " + s.cfg.Can.Report + "." + more
	case k.Access == Write && k.Project != "":
		return says + ", for the project " + s.called(k.Project) + ". You can " + s.cfg.Can.Write + "." + more
	case k.Access == Read:
		if k.Project != "" {
			says += ", for the project " + s.called(k.Project)
		}
		return says + ". You can " + s.cfg.Can.Read + "." + more
	}
	// An older key that the words above are not true of: only the app knows
	// what it can do, and has said so.
	can := strings.TrimSuffix(cmp.Or(oneLine(k.Can), "what it could before"), ".")
	return says + ", with an older key. What it can do: " + can + "." + more
}

// called is a project's name, or its id when there is no other to be had.
func (s *Store) called(id string) string {
	p, err := FindProject(s.db, id)
	if err != nil {
		return id
	}
	return oneLine(p.Name)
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
// with words that are for the caller to read.
func (s *Store) NotAllowed(k Key, needs string) error {
	return &notAllowedError{Needs("This", needs, s.Says(k))}
}

type notAllowedError struct{ text string }

func (e *notAllowedError) Error() string        { return e.text }
func (e *notAllowedError) Is(target error) bool { return target == ErrNotAllowed }
