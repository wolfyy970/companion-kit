package access

import (
	"database/sql"
	"errors"
	"sync"
	"time"
)

// A machine that reports for itself collects its own key, so that it passes
// through nobody's hands. What it collects the key with is a request, which is
// allowed as it is made.

const (
	reportLife = 10 * time.Minute // to be collected by the machine it was made for, which is waiting for it
	pollEvery  = 3 * time.Second

	triesWindow  = 5 * time.Minute
	triesAllowed = 10
	triesTracked = 1024
)

// Why a key can't be collected. The words are those of the OAuth device flow
// (RFC 8628).
var (
	ErrSlowDown = errors.New("slow_down")
	ErrExpired  = errors.New("expired_token")
)

// AllowReport makes a request for a key that can only report on subject. by is
// the key that may change the subject, as Caller gave it: by its id it is looked
// up again, and it has to work still. One without an id gets nothing. What collects the key never passes it to
// anybody else. The key goes with its subject, and not with whoever had it made.
func (s *Store) AllowReport(by Key, subject, holder string) (secret string, err error) {
	if !by.Changes() || subject == "" {
		return "", s.NotAllowed(by, Write)
	}
	if holder, err = CheckName("holder", holder); err != nil {
		return "", err
	}
	now := s.cfg.Now().UTC()
	secret = random(32)
	err = s.tx(func(tx *sql.Tx) error {
		if err := s.stillWorks(tx, by); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM access_requests WHERE expires_at < ?`, stamp(now.Add(-remembered))); err != nil {
			return err
		}
		// The columns that stay empty are from when anybody could ask for a key.
		_, err := tx.Exec(`INSERT INTO access_requests
			(id, secret_digest, phrase, access, project, project_name, holder, subject, asker, network, peer, state, allowed_by, asked_at, expires_at)
			VALUES (?, ?, '', 'report', '', '', ?, ?, '', '', '', 'allowed', ?, ?, ?)`,
			"req_"+random(12), digest(secret), holder, subject, by.Holder, stamp(now), stamp(now.Add(reportLife)))
		return err
	})
	if err != nil {
		return "", err
	}
	return secret, nil
}

// Collect makes the key a request is for. It works once. A request from before,
// for any other key, is over: nobody can allow it any more.
func (s *Store) Collect(secret string) (k Key, raw string, err error) {
	now := s.cfg.Now().UTC()
	hash := digest(secret)
	if s.tooSoon(hash, now) {
		return Key{}, "", ErrSlowDown
	}
	err = s.tx(func(tx *sql.Tx) (err error) {
		var id, state, expires string
		k.Access = Report
		err = tx.QueryRow(`SELECT id, holder, subject, state, allowed_by, expires_at FROM access_requests WHERE secret_digest = ? AND access = 'report'`,
			hash).Scan(&id, &k.Holder, &k.Subject, &state, &k.MadeBy, &expires)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNoKey
		}
		if err != nil {
			return err
		}
		if state != "allowed" || expires <= stamp(now) {
			return ErrExpired
		}
		if _, err := tx.Exec(`UPDATE access_requests SET state = 'collected' WHERE id = ?`, id); err != nil {
			return err
		}
		k, raw, err = s.insertKey(tx, k)
		return err
	})
	if err != nil {
		return Key{}, "", err
	}
	if p, err := s.placed(k); err == nil { // it is given out once, so it goes out either way
		k = p
	}
	return k, raw, nil
}

// tooSoon notes that a request was asked about, and says whether that is
// sooner than the interval it was given, less a second for the clocks.
func (s *Store) tooSoon(hash string, now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for h, at := range s.polled {
		if now.Sub(at) >= pollEvery || now.Before(at) {
			delete(s.polled, h)
		}
	}
	last, seen := s.polled[hash]
	if seen && now.Sub(last) < pollEvery-time.Second {
		return true
	}
	if len(s.polled) < triesTracked {
		s.polled[hash] = now
	}
	return false
}

// tries counts the bad requests and wrong guesses from each address.
type tries struct {
	mu sync.Mutex
	by map[string][]time.Time
}

func recent(at []time.Time, now time.Time) []time.Time {
	for len(at) > 0 && now.Sub(at[0]) >= triesWindow {
		at = at[1:]
	}
	return at
}

func (t *tries) spent(address string, now time.Time) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(recent(t.by[address], now)) >= triesAllowed
}

func (t *tries) add(address string, now time.Time) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.by == nil {
		t.by = map[string][]time.Time{}
	}
	if len(t.by) >= triesTracked {
		for a, at := range t.by {
			if len(recent(at, now)) == 0 {
				delete(t.by, a)
			}
		}
		for a := range t.by { // still full, so one of them gets off lightly
			if len(t.by) < triesTracked {
				break
			}
			delete(t.by, a)
		}
	}
	t.by[address] = append(recent(t.by[address], now), now)
}
