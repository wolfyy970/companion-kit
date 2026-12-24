package access

import (
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"math/big"
	"strings"
	"sync"
	"time"
)

const (
	requestLife = 24 * time.Hour   // to be allowed, and then again to be collected. The owner may be away
	reportLife  = 10 * time.Minute // to be collected by the machine it was made for, which is waiting for it
	pollEvery   = 3 * time.Second
	// maxWaiting is how many the owner is shown at a time. One more takes the
	// place of another: see makeRoom.
	maxWaiting = 32
	// maxAsks is how many requests one address may have waiting or refused at
	// a time. Those the owner allowed don't count. One machine may have agents
	// in many projects, and they all wait until the owner is back.
	maxAsks = 10
	// refusedLife is how long a refused one counts. An honest agent has to be
	// able to ask again, once its owner has told it what was wrong.
	refusedLife = 10 * time.Minute

	triesWindow  = 5 * time.Minute
	triesAllowed = 10
	triesTracked = 1024
)

// Why a key can't be collected yet, or ever. The words are those of the OAuth
// device flow (RFC 8628).
var (
	ErrPending  = errors.New("authorization_pending")
	ErrSlowDown = errors.New("slow_down")
	ErrRefused  = errors.New("access_denied")
	ErrExpired  = errors.New("expired_token")

	ErrTooMany = errors.New("too many requests from this address are waiting. Go on with one you have, or have the owner answer them and ask again ten minutes later")
)

// Request is somebody waiting for the owner to allow them a key. Everything in
// it but the phrase is only what they said.
type Request struct {
	ID          string    `json:"id"`
	Phrase      string    `json:"phrase"`
	Access      string    `json:"access"`
	Project     string    `json:"project,omitempty"`
	ProjectName string    `json:"project_name,omitempty"`
	NewProject  bool      `json:"new_project,omitempty"` // allowing it adds the project
	SameName    bool      `json:"same_name,omitempty"`   // another project has the name too, so the owner needs the id
	Holder      string    `json:"holder"`
	AskedAt     time.Time `json:"asked_at"`
	ExpiresAt   time.Time `json:"expires_at"`
}

// Ask is what somebody without a key sends.
type Ask struct {
	Project string `json:"project"`
	Name    string `json:"name"`
	Access  string `json:"access"`
	Holder  string `json:"holder"`
	From    Origin `json:"-"`
}

// Origin is where a request came from.
type Origin struct {
	// Asker is the one address, and what is counted against it is counted
	// against nobody else. Every machine at home may share a network.
	Asker string
	// Network is the network that address is in, and Peer the one the
	// connection came from. They differ only behind a proxy, where Asker and
	// Network are what it was told.
	Network, Peer string
}

var words = []string{
	"amber", "anchor", "apple", "aspen", "autumn", "badger", "bamboo", "basket", "beacon", "birch", "bridge", "bronze",
	"candle", "canyon", "cedar", "cherry", "clover", "cobalt", "copper", "coral", "cotton", "crane", "delta", "desert",
	"ember", "falcon", "feather", "fern", "forest", "garden", "ginger", "granite", "harbor", "hazel", "heron", "honey",
	"island", "ivory", "jasper", "juniper", "kettle", "lantern", "lemon", "linen", "maple", "marble", "meadow", "mellow",
	"nectar", "north", "ocean", "olive", "orchid", "otter", "pebble", "pepper", "pine", "planet", "quartz", "ribbon",
	"river", "saddle", "silver", "summer", "tulip", "velvet", "walnut", "willow",
}

func pick(n int) int {
	i, _ := rand.Int(rand.Reader, big.NewInt(int64(n))) // never fails: it stops the program instead
	return int(i.Int64())
}

func newPhrase() string {
	return fmt.Sprintf("%s-%s-%d", words[pick(len(words))], words[pick(len(words))], 10+pick(90))
}

// Ask records a request and returns what only the asker gets to know: the
// secret that collects the key.
func (s *Store) Ask(a Ask) (secret string, r Request, err error) {
	if a.Holder, err = CheckName("holder", a.Holder); err != nil {
		return "", Request{}, err
	}
	switch a.Access {
	case Read, Write:
		if a.Project, a.Name, err = checkProject(a.Project, a.Name); err != nil {
			return "", Request{}, err
		}
	case Owner:
		if a.Project != "" {
			return "", Request{}, refuse("an owner has no project. Leave it out")
		}
		a.Name = ""
	default:
		return "", Request{}, refuse("access must be read, write or owner")
	}
	now := s.cfg.Now().UTC()
	secret = random(32)
	full := false
	err = s.tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`DELETE FROM access_requests WHERE expires_at < ?`, stamp(now.Add(-requestLife))); err != nil {
			return err
		}
		waiting, err := s.waiting(tx, now)
		if err != nil {
			return err
		}
		var asked int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM access_requests WHERE asker = ? AND state IN ('waiting', 'refused') AND expires_at > ?`,
			a.From.Asker, stamp(now)).Scan(&asked); err != nil {
			return err
		}
		if a.From.Asker != "" && asked >= maxAsks {
			return ErrTooMany
		}
		isNew, sameName := false, false
		if a.Access != Owner {
			p, err := s.openProject(tx, a.Project)
			switch {
			case err == nil:
				a.Name = p.Name // what the owner called it, not what the asker says
				if _, sameName, err = lookalike(tx, p.ID, p.Name); err != nil {
					return err
				}
			case !errors.Is(err, ErrNotFound):
				return err
			default:
				if err := nameFree(tx, a.Project, a.Name); err != nil {
					return err
				}
			}
			isNew = err != nil
		}
		phrase := newPhrase()
		for taken(waiting, phrase) {
			phrase = newPhrase()
		}
		r = Request{ID: "req_" + random(12), Phrase: phrase, Access: a.Access, Project: a.Project, ProjectName: a.Name,
			NewProject: isNew, SameName: sameName, Holder: a.Holder, AskedAt: now, ExpiresAt: now.Add(requestLife)}
		if full = len(waiting) >= maxWaiting; full {
			if err := makeRoom(tx, a.From, now); err != nil {
				return err
			}
		}
		return insertRequest(tx, secret, r, "", a.From, "waiting", "")
	})
	if err != nil {
		return "", Request{}, err
	}
	if s.cfg.Asked != nil && !full { // the owner has been told often enough
		s.cfg.Asked(r)
	}
	return secret, r, nil
}

// makeRoom gives up one waiting request for a new one, so that nobody can keep
// others out by asking a lot. It goes by who takes up the most: first the
// network the connections come from, which nobody can make up, then the network
// and the address of the asker. Between equals, such as one machine that asks
// from many addresses and its honest neighbour, it gives up one that nobody has
// come back for, and then the oldest.
func makeRoom(tx *sql.Tx, from Origin, now time.Time) error {
	_, err := tx.Exec(`DELETE FROM access_requests WHERE id = (
		SELECT id FROM access_requests WHERE state = 'waiting' AND expires_at > ?
		ORDER BY COUNT(*) OVER (PARTITION BY peer) + (peer = ?) DESC,
			COUNT(*) OVER (PARTITION BY peer, network) + (peer = ? AND network = ?) DESC,
			COUNT(*) OVER (PARTITION BY asker) + (asker = ?) DESC,
			polled, asked_at, id
		LIMIT 1)`, stamp(now), from.Peer, from.Peer, from.Network, from.Asker)
	return err
}

// AllowReport makes a request that is allowed already, for a key that can only
// report on subject. by is the key that may change the subject, as Who gave it:
// by its id it is looked up again, and it has to work still. What collects
// the key never passes it to anybody else. The key goes with its subject, and
// not with whoever had it made.
func (s *Store) AllowReport(by Key, subject, holder string) (secret string, err error) {
	if !by.Changes() || subject == "" {
		return "", s.NotAllowed(by, Write)
	}
	if holder, err = CheckName("holder", holder); err != nil {
		return "", err
	}
	now := s.cfg.Now().UTC()
	secret = random(32)
	r := Request{ID: "req_" + random(12), Access: Report, Holder: holder, AskedAt: now, ExpiresAt: now.Add(reportLife)}
	err = s.tx(func(tx *sql.Tx) error {
		if err := s.stillWorks(tx, by); err != nil {
			return err
		}
		return insertRequest(tx, secret, r, subject, Origin{}, "allowed", by.Holder)
	})
	if err != nil {
		return "", err
	}
	return secret, nil
}

func insertRequest(tx *sql.Tx, secret string, r Request, subject string, from Origin, state, allowedBy string) error {
	_, err := tx.Exec(`INSERT INTO access_requests
		(id, secret_digest, phrase, access, project, project_name, holder, subject, asker, network, peer, state, allowed_by, asked_at, expires_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		r.ID, digest(secret), r.Phrase, r.Access, r.Project, r.ProjectName, r.Holder, subject, from.Asker, from.Network, from.Peer, state, allowedBy, stamp(r.AskedAt), stamp(r.ExpiresAt))
	return err
}

func taken(waiting []Request, phrase string) bool {
	for _, r := range waiting {
		if r.Phrase == phrase {
			return true
		}
	}
	return false
}

// Waiting lists the requests the owner has not answered.
func (s *Store) Waiting() (out []Request, err error) {
	err = s.tx(func(tx *sql.Tx) error {
		if out, err = s.waiting(tx, s.cfg.Now()); err != nil {
			return err
		}
		for i, r := range out {
			if r.Project != "" && !r.NewProject {
				if _, out[i].SameName, err = lookalike(tx, r.Project, r.ProjectName); err != nil {
					return err
				}
			}
		}
		return nil
	})
	return out, err
}

func (s *Store) waiting(tx *sql.Tx, now time.Time) ([]Request, error) {
	rows, err := tx.Query(`SELECT r.id, r.phrase, r.access, r.project, COALESCE(p.name, r.project_name),
			r.project != '' AND p.id IS NULL, r.holder, r.asked_at, r.expires_at
		FROM access_requests r LEFT JOIN access_projects p ON p.id = r.project
		WHERE r.state = 'waiting' AND r.expires_at > ? ORDER BY r.asked_at, r.id`, stamp(now))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []Request{}
	for rows.Next() {
		var (
			r              Request
			asked, expires string
		)
		if err := rows.Scan(&r.ID, &r.Phrase, &r.Access, &r.Project, &r.ProjectName, &r.NewProject, &r.Holder, &asked, &expires); err != nil {
			return nil, err
		}
		if r.AskedAt, err = time.Parse(layout, asked); err != nil {
			return nil, err
		}
		if r.ExpiresAt, err = time.Parse(layout, expires); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Answer allows or refuses a waiting request. access may lower what was asked
// for: a write request may be allowed as read. Empty means as asked. by is the
// owner answering.
func (s *Store) Answer(id string, allow bool, access, by string) (Request, error) {
	return s.answer(Key{Holder: by}, withID(id), allow, access)
}

func withID(id string) func(Request) bool { return func(r Request) bool { return r.ID == id } }

// AllowPhrase allows the request with a phrase, for somebody who is on the
// server's own machine.
func (s *Store) AllowPhrase(phrase, by string) (Request, error) {
	phrase = strings.ToLower(strings.TrimSpace(phrase))
	return s.answer(Key{Holder: by}, func(r Request) bool { return r.Phrase == phrase }, true, "")
}

func (s *Store) answer(by Key, is func(Request) bool, allow bool, access string) (r Request, err error) {
	now := s.cfg.Now().UTC()
	err = s.tx(func(tx *sql.Tx) error {
		if err := s.stillWorks(tx, by); err != nil {
			return err
		}
		waiting, err := s.waiting(tx, now)
		if err != nil {
			return err
		}
		for _, w := range waiting {
			if is(w) {
				r = w
			}
		}
		if r.ID == "" {
			return fmt.Errorf("that request has been answered or has run out: %w", ErrNotFound)
		}
		if !allow {
			_, err := tx.Exec(`UPDATE access_requests SET state = 'refused', expires_at = MIN(expires_at, ?) WHERE id = ?`, stamp(now.Add(refusedLife)), r.ID)
			return err
		}
		if access != "" && access != r.Access {
			if access != Read || r.Access != Write {
				return refuse("a request can only be allowed as asked, or as read instead of write")
			}
			r.Access = Read
		}
		if r.NewProject {
			// This ends every request for the id. What follows brings this one back.
			if _, err := s.addProject(tx, Project{ID: r.Project, Name: r.ProjectName}); err != nil {
				return err
			}
		}
		r.ExpiresAt = now.Add(requestLife)
		_, err = tx.Exec(`UPDATE access_requests SET state = 'allowed', access = ?, allowed_by = ?, expires_at = ? WHERE id = ?`,
			r.Access, by.Holder, stamp(r.ExpiresAt), r.ID)
		return err
	})
	if err != nil {
		return Request{}, err
	}
	return r, nil
}

// Collect makes the key an allowed request is for. It works once.
func (s *Store) Collect(secret string) (k Key, raw string, err error) {
	now := s.cfg.Now().UTC()
	hash := digest(secret)
	if s.tooSoon(hash, now) {
		return Key{}, "", ErrSlowDown
	}
	first := false // that somebody came back for it
	err = s.tx(func(tx *sql.Tx) (err error) {
		var id, state, expires string
		err = tx.QueryRow(`SELECT id, access, project, holder, subject, state, allowed_by, expires_at, NOT polled
			FROM access_requests WHERE secret_digest = ?`, hash).Scan(&id, &k.Access, &k.Project, &k.Holder, &k.Subject, &state, &k.MadeBy, &expires, &first)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNoKey
		}
		if err != nil {
			return err
		}
		switch {
		case state == "refused":
			return ErrRefused
		case state == "collected" || expires <= stamp(now): // collected, or over before it was: see endProject
			return ErrExpired
		case state == "waiting":
			return ErrPending
		}
		if _, err := tx.Exec(`UPDATE access_requests SET state = 'collected' WHERE id = ?`, id); err != nil {
			return err
		}
		k, raw, err = s.insertKey(tx, k)
		return err
	})
	if errors.Is(err, ErrPending) && first {
		if _, err := s.db.Exec(`UPDATE access_requests SET polled = 1 WHERE secret_digest = ?`, hash); err != nil {
			return Key{}, "", err
		}
	}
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
