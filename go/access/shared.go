package access

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

// There is one read key and one write key for all agents. The owner copies the
// same one for each, so the server keeps these two in a file that only its own
// user can read. Of any other key there is only the digest.

const (
	// everybody is what these two have in place of a project. No project can have
	// this id, so an older version of the kit lets them change nothing.
	everybody = "-"

	changeOver = 24 * time.Hour      // how long a replaced key goes on working
	remembered = 90 * 24 * time.Hour // how long whoever has a stopped key is told what became of it
)

// AgentKey is the key of all agents with this access, read or write, for its
// owner to copy. It is made the first time, and the same one after that.
func (s *Store) AgentKey(access, by string) (k Key, raw string, err error) {
	return s.agentKey(Key{Holder: by, itself: true}, access)
}

func (s *Store) agentKey(by Key, access string) (k Key, raw string, err error) {
	return s.sharedKey(by, access, func(tx *sql.Tx, kept string) (Key, string, error) {
		k, err := s.keyBy(tx, "digest", digest(kept))
		if err == nil && k.Shared && k.Access == access && k.ReplacedAt == nil && k.stoppedAt == nil {
			return k, kept, nil
		}
		if err != nil && !errors.Is(err, ErrNotFound) {
			return Key{}, "", err
		}
		// If there is one all the same, nobody can copy it any more. Those who have
		// it go on for a day.
		return s.nextKey(tx, by, access, changeOver)
	})
}

// NewAgentKey puts a new key in the place of the one all agents with this access
// have. The old one goes on working for a day, or stops now if somebody else may
// have it.
func (s *Store) NewAgentKey(access string, now bool, by string) (k Key, raw string, err error) {
	return s.newAgentKey(Key{Holder: by, itself: true}, access, now)
}

func (s *Store) newAgentKey(by Key, access string, now bool) (k Key, raw string, err error) {
	return s.sharedKey(by, access, func(tx *sql.Tx, _ string) (Key, string, error) {
		left := changeOver
		if now {
			left = 0
		}
		return s.nextKey(tx, by, access, left)
	})
}

// sharedKey does one step with the key of all agents that is in the file, and
// keeps the one that comes out of it there.
func (s *Store) sharedKey(by Key, access string, step func(tx *sql.Tx, kept string) (Key, string, error)) (k Key, raw string, err error) {
	if access != Read && access != Write {
		return Key{}, "", refuse("agents have a key for read and one for write")
	}
	err = s.tx(func(tx *sql.Tx) error { // one at a time, so a double press makes one key
		if err := s.stillWorks(tx, by); err != nil {
			return err
		}
		kept, err := readKeys(s.cfg.KeyFile)
		if err != nil {
			return err
		}
		if k, raw, err = step(tx, kept[access]); err != nil || raw == kept[access] {
			return err
		}
		kept[access] = raw
		return writeKeys(s.cfg.KeyFile, kept)
	})
	if err != nil {
		return Key{}, "", err
	}
	return k, raw, nil
}

// nextKey makes the key of all agents with this access, and gives any before it
// this long to go on.
func (s *Store) nextKey(tx *sql.Tx, by Key, access string, left time.Duration) (Key, string, error) {
	k, raw, err := s.insertKey(tx, Key{Access: access, Shared: true, Holder: "All agents", MadeBy: by.Holder})
	if err != nil {
		return Key{}, "", err
	}
	now := s.cfg.Now()
	ends := stamp(now.Add(left))
	_, err = tx.Exec(`UPDATE access_keys SET replaced_at = COALESCE(replaced_at, ?), stops_at = MIN(COALESCE(stops_at, ?), ?)
		WHERE project = ? AND access = ? AND stopped_at IS NULL AND id <> ?`, stamp(now), ends, ends, everybody, access, k.ID)
	return k, raw, err
}

func readKeys(file string) (map[string]string, error) {
	kept := map[string]string{}
	text, err := os.ReadFile(file)
	if errors.Is(err, fs.ErrNotExist) {
		return kept, nil
	}
	if err != nil {
		return nil, err
	}
	if json.Unmarshal(text, &kept) != nil || kept == nil {
		return map[string]string{}, nil // what can't be read is as good as gone
	}
	return kept, nil
}

// writeKeys puts the whole file in place at once, so that it is never half there.
func writeKeys(file string, kept map[string]string) error {
	text, err := json.Marshal(kept)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
		return err
	}
	next := file + ".new"
	if err := os.Remove(next); err != nil && !errors.Is(err, fs.ErrNotExist) { // one that is left may be open to others
		return err
	}
	if err := os.WriteFile(next, text, 0o600); err != nil {
		return err
	}
	return os.Rename(next, file)
}

// stoppedError is an ErrNoKey for a key that was one here. Whoever has it is told
// what became of it.
type stoppedError struct{ text, access string }

func (e *stoppedError) Error() string        { return e.text }
func (e *stoppedError) Is(target error) bool { return target == ErrNoKey }

// Refusal is what somebody is told whose key doesn't work. err is an ErrNoKey.
func Refusal(err error) string {
	var stopped *stoppedError
	if errors.As(err, &stopped) {
		return stopped.text
	}
	return ErrNoKey.Error()
}

const askForIt = "through your environment's own form for secrets, and never in the chat"

func ended(k Key, at, now time.Time) error {
	switch {
	case now.Sub(at) >= remembered:
		return ErrNoKey
	case k.ReplacedAt != nil:
		return &stoppedError{fmt.Sprintf("The owner replaced this key on %s, and it has stopped. Ask the owner for the new one, %s.", day(*k.ReplacedAt), askForIt), k.Access}
	}
	return &stoppedError{fmt.Sprintf("This key was stopped on %s. Ask the owner if you still need access.", day(at)), k.Access}
}

func day(t time.Time) string { return t.Local().Format("Jan 2, 3:04 PM MST") }
