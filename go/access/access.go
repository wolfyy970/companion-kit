// Package access is who may use an app's server, and what they may do: its
// projects, the keys the owner hands to agents, and the agents that have
// registered with one. The contract is ../../contract/access.md.
//
// It keeps its own access_* tables in the app's SQLite database and names no
// app. The app says what its things are, and what one key may do to them.
package access

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
)

// What a key may do.
const (
	Read   = "read"   // see everything, change nothing
	Write  = "write"  // read, and change what belongs to its own project
	Owner  = "owner"  // everything, and the only one that makes and removes keys
	Report = "report" // send readings about its one subject, and nothing else
)

var infix = map[string]string{Read: "_ro_", Write: "_rw_", Owner: "_ow_", Report: "_ing_"}

// Errors a caller can be told about. An *InputError says what was wrong with
// what was sent.
var (
	ErrNoKey      = errors.New("missing or unknown key")
	ErrNotAllowed = errors.New("this key may not do that")
	ErrNotFound   = errors.New("not found")
	ErrExists     = errors.New("that id is already used")
	ErrRemoving   = errors.New("that project is being removed. Try again in a moment. If it stays that way, the owner can remove it once more")
	ErrStillThere = errors.New("that agent was there in the last 30 days and still has the key. To take its access away, make a new key")
	ErrLastOwner  = errors.New("the last owner key can't be removed")
)

// InputError is something wrong with what the caller sent.
type InputError struct{ Text string }

func (e *InputError) Error() string { return e.Text }

func refuse(format string, args ...any) error { return &InputError{fmt.Sprintf(format, args...)} }

// Key is what a key may do, and who holds it. The key itself is never kept.
type Key struct {
	ID     string `json:"id"`
	Access string `json:"access"`
	// Project is empty for an owner and for the keys of all agents. A report key
	// has none of its own: it goes with its subject, so this is whose that is now.
	// Only a read or write key from before those has one.
	Project string `json:"project,omitempty"`
	Holder  string `json:"holder"` // who has it, such as "Mira's Mac", or the name an agent registered with
	// Shared marks the one read or the one write key that all agents have. Which
	// of them calls is in Agent, RunsIn and Apps, once it has registered.
	Shared     bool       `json:"shared,omitempty"`
	Agent      string     `json:"agent,omitempty"`
	RunsIn     string     `json:"runs_in,omitempty"`
	Apps       []string   `json:"apps,omitempty"`
	Subject    string     `json:"subject,omitempty"` // the one thing a report key is for
	MadeBy     string     `json:"made_by,omitempty"`
	MadeAt     time.Time  `json:"made_at"`
	LastUsedAt *time.Time `json:"last_used_at,omitempty"`
	// Older marks a key from before this model, which may still be the owner's
	// own sign-in. Its ID in List must match Who. Can says what it may do, and
	// Access is empty when none of the four fits: then only the app knows what
	// it opens, and none of the calls here do.
	Older bool   `json:"older,omitempty"`
	Can   string `json:"can,omitempty"`
	// ReplacedAt is when a new key came in the place of a shared one, and StopsAt
	// how long that still works.
	ReplacedAt *time.Time `json:"replaced_at,omitempty"`
	StopsAt    *time.Time `json:"stops_at,omitempty"`

	stoppedAt *time.Time
	// strayID marks a call with an Agent-Id that isn't one of this key's agents.
	strayID bool
	// itself marks what the app does by itself, which has no key. Only the calls
	// here that are for that set it.
	itself bool
}

// Sees reports whether a key may be shown anything at all.
func (k Key) Sees() bool {
	return (k.Access == Read || k.Access == Write || k.Access == Owner) && !k.Unregistered()
}

// Changes reports whether a key may change anything at all. MayChange says what.
func (k Key) Changes() bool { return (k.Access == Write || k.Access == Owner) && !k.Unregistered() }

// Project is who things and keys belong to.
type Project struct {
	ID      string    `json:"id"`
	Name    string    `json:"name"`
	AddedAt time.Time `json:"added_at"`
	// Repo is its repository, if it is known: owner/name on GitHub, and with the
	// host in front anywhere else.
	Repo string `json:"repo,omitempty"`
	// Removing says that the owner has removed it and that it isn't gone yet. If it
	// stays so, whoever was removing it died, and the owner has to do it again.
	Removing bool `json:"removing,omitempty"`
}

// Querier is one transaction, for a count that has to agree with it.
type Querier interface {
	QueryRow(query string, args ...any) *sql.Row
}

// Older is an app's keys from before this model. They keep working, with the
// powers they had, until the app has none left and drops this.
type Older interface {
	// Who finds one, and says that it is Older: without that it opens nothing.
	// ErrNoKey when it is not one of them.
	Who(raw string) (Key, error)
	// List has every one that works. One with a project of its own ends when that
	// goes, or when another project takes its id: MadeAt says which of the two it
	// is from, and without it, it ends then too.
	List() ([]Key, error)
	// Stop stops one, inside tx and nowhere else: what comes of it there decides
	// whether it holds. ErrNotFound when it is not one of them.
	Stop(tx *sql.Tx, id string) error
	// Owners counts the owner keys among them that work, as q has them.
	Owners(q Querier) (int, error)
	// Works looks a key that Who gave up again, inside q, just before something
	// is given out on its word. ErrNoKey when it was stopped or changed since.
	Works(q Querier, k Key) error
}

// Config is what makes this one app's.
type Config struct {
	App    string           // what people call it
	Prefix string           // what its keys start with
	Now    func() time.Time // time.Now when nil
	Older  Older            // nil when there never were any
	// KeyFile is where the server keeps the two keys of all agents, for their owner
	// to copy: a file of its own, that only the server's user can read. Leave it
	// out of backups.
	KeyFile string
	// Folder is where the guide has an agent keep its key: ~/.<app> when
	// empty. An app whose server keeps its own data there needs another.
	Folder string
	// Can is what a key may do here, in the app's own words. Agents and the
	// owner read them, in Says, in the guide and in the prompts to copy.
	Can Can
	// Whose says which project a report key's subject belongs to now. Empty is
	// the owner. A subject that moves takes its keys with it.
	Whose func(subject string) (project string, err error)
	// Added says a project is new, for an app that keeps more about each. It is
	// part of the same transaction: an error leaves the project out.
	Added func(tx *sql.Tx, p Project) error
	// Removed says a project is going, its own keys already stopped, those in
	// Older too. The app decides what happens to its things, and calls
	// StopReports for each it lets go of. Nobody is given anything for the
	// project until this returns.
	// After an error the project is still there, without keys, and the owner can
	// remove it again. If the program dies in here it is there too, and nobody is
	// given anything for it until the owner does. So this may find its work half done.
	Removed func(project string) error
	// ThroughProxy lets a machine collect its key through a proxy, which has to
	// say who it is for in X-Forwarded-For. Without it only one that reaches the
	// server directly may.
	ThroughProxy bool
}

// Store is one app's projects, keys and requests.
type Store struct {
	db  *sql.DB
	cfg Config

	server string // see ServerID

	beat time.Duration // how often sayAlive says so

	mu     sync.Mutex
	polled map[string]time.Time // when each key was last asked for
	tries  tries
}

const schema = `
CREATE TABLE IF NOT EXISTS access_projects (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	added_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS access_keys (
	id TEXT PRIMARY KEY,
	digest TEXT NOT NULL UNIQUE,
	access TEXT NOT NULL CHECK (access IN ('read', 'write', 'owner', 'report')),
	project TEXT NOT NULL,
	holder TEXT NOT NULL,
	subject TEXT NOT NULL,
	made_by TEXT NOT NULL,
	made_at TEXT NOT NULL,
	last_used_at TEXT,
	stopped_at TEXT
);
CREATE TABLE IF NOT EXISTS access_requests (
	id TEXT PRIMARY KEY,
	secret_digest TEXT NOT NULL UNIQUE,
	phrase TEXT NOT NULL,
	access TEXT NOT NULL,
	project TEXT NOT NULL,
	project_name TEXT NOT NULL,
	holder TEXT NOT NULL,
	subject TEXT NOT NULL,
	asker TEXT NOT NULL,
	network TEXT NOT NULL,
	peer TEXT NOT NULL,
	polled INTEGER NOT NULL DEFAULT 0,
	state TEXT NOT NULL CHECK (state IN ('waiting', 'allowed', 'refused', 'collected')),
	allowed_by TEXT NOT NULL,
	asked_at TEXT NOT NULL,
	expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS access_agents (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	runs_in TEXT NOT NULL,
	purpose TEXT NOT NULL,
	access TEXT NOT NULL,
	key_id TEXT NOT NULL,
	key_since TEXT NOT NULL,
	registered_at TEXT NOT NULL,
	last_used_at TEXT NOT NULL,
	seen_at TEXT,
	tried INTEGER NOT NULL DEFAULT 0,
	tried_at TEXT
);
CREATE TABLE IF NOT EXISTS access_agent_apps (
	agent TEXT NOT NULL,
	project TEXT NOT NULL,
	PRIMARY KEY (agent, project)
);
CREATE TABLE IF NOT EXISTS access_sessions (
	id TEXT PRIMARY KEY,
	agent TEXT NOT NULL,
	at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS access_server (id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS access_removals (
	project TEXT PRIMARY KEY,
	added_at TEXT NOT NULL,
	token TEXT NOT NULL,
	alive_at TEXT NOT NULL
);`

// Open sets up the tables in the app's database.
func Open(db *sql.DB, cfg Config) (*Store, error) {
	if cfg.App == "" || cfg.Prefix == "" {
		return nil, errors.New("access: the app needs a name and a prefix")
	}
	if cfg.KeyFile == "" {
		return nil, errors.New("access: the app needs a file to keep the keys of its agents in")
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	var err error
	if cfg.Can, err = cfg.Can.filled(); err != nil {
		return nil, err
	}
	if _, err := db.Exec(schema); err != nil {
		return nil, fmt.Errorf("access: set up tables: %w", err)
	}
	s := &Store{db: db, cfg: cfg, beat: aliveEvery, polled: map[string]time.Time{}}
	if err := s.tx(bringUp); err != nil {
		return nil, fmt.Errorf("access: bring the tables up to date: %w", err)
	}
	if err := s.tx(s.named); err != nil {
		return nil, fmt.Errorf("access: the server's own id: %w", err)
	}
	return s, nil
}

// named reads the server's own id, and makes it the first time.
func (s *Store) named(tx *sql.Tx) error {
	err := tx.QueryRow(`SELECT id FROM access_server`).Scan(&s.server)
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	s.server = "server_" + random(12)
	_, err = tx.Exec(`INSERT INTO access_server (id) VALUES (?)`, s.server)
	return err
}

// ServerID is this server's own id: random, made once and kept with its data. It
// goes as serverId in what the server says of itself to whoever looks for it on the
// network, /.well-known/<app>.json, so that one the owner knows isn't on the list
// twice under two addresses. Everybody may read it and say it too, so it proves
// nothing and opens nothing.
func (s *Store) ServerID() string { return s.server }

// bringUp gives the tables of an older version what has been added since. That
// version can go on using them.
func bringUp(tx *sql.Tx) error {
	for _, c := range [][3]string{
		{"access_projects", "repo", "TEXT NOT NULL DEFAULT ''"},
		{"access_keys", "replaced_at", "TEXT"},
		{"access_keys", "stops_at", "TEXT"},
	} {
		var there bool
		if err := tx.QueryRow(`SELECT COUNT(*) > 0 FROM pragma_table_info(?) WHERE name = ?`, c[0], c[1]).Scan(&there); err != nil {
			return err
		}
		if !there {
			if _, err := tx.Exec(`ALTER TABLE ` + c[0] + ` ADD COLUMN ` + c[1] + ` ` + c[2]); err != nil {
				return err
			}
		}
	}
	return nil
}

// Every time has the same width, so that text compares as time does.
const layout = "2006-01-02T15:04:05.000000000Z"

func stamp(t time.Time) string { return t.UTC().Format(layout) }

func digest(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func random(bytes int) string {
	b := make([]byte, bytes)
	_, _ = rand.Read(b) // never fails: it stops the program instead
	return hex.EncodeToString(b)
}

// tx runs one step that happens as a whole or not at all, and never beside
// another. SQLite begins a transaction without a lock unless the app has set it
// up otherwise, and then what was read may no longer hold when it writes. So it
// begins with a write, which changes nothing and takes the lock.
func (s *Store) tx(do func(*sql.Tx) error) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }() // does nothing after a commit
	if _, err := tx.Exec(`UPDATE access_projects SET id = id WHERE FALSE`); err != nil {
		return err
	}
	if err := do(tx); err != nil {
		return err
	}
	return tx.Commit()
}

const keyColumns = `id, access, project, holder, subject, made_by, made_at, last_used_at, replaced_at, stops_at, stopped_at`

func scanKey(row interface{ Scan(...any) error }) (Key, error) {
	var (
		k                              Key
		made                           string
		used, replaced, stops, stopped sql.NullString
	)
	if err := row.Scan(&k.ID, &k.Access, &k.Project, &k.Holder, &k.Subject, &k.MadeBy, &made, &used, &replaced, &stops, &stopped); err != nil {
		return Key{}, err
	}
	switch {
	case k.Project == everybody:
		k.Project, k.Shared = "", true
	case k.Access == Read || k.Access == Write:
		k.Older = true // from when each had a project of its own
	}
	var err error
	if k.MadeAt, err = time.Parse(layout, made); err != nil {
		return Key{}, err
	}
	for _, t := range []struct {
		text sql.NullString
		at   **time.Time
	}{{used, &k.LastUsedAt}, {replaced, &k.ReplacedAt}, {stops, &k.StopsAt}, {stopped, &k.stoppedAt}} {
		if *t.at, err = maybe(t.text); err != nil {
			return Key{}, err
		}
	}
	return k, nil
}

func maybe(text sql.NullString) (*time.Time, error) {
	if !text.Valid {
		return nil, nil
	}
	t, err := time.Parse(layout, text.String)
	return &t, err
}

// keyBy finds a key by its id or digest, whether it works or not. One whose time
// is over is stopped by that, and stays so if the clock is put back.
func (s *Store) keyBy(db interface {
	Querier
	execer
}, column, value string) (Key, error) {
	k, err := scanKey(db.QueryRow(`SELECT `+keyColumns+` FROM access_keys WHERE `+column+` = ?`, value))
	if errors.Is(err, sql.ErrNoRows) {
		return Key{}, ErrNotFound
	}
	if err != nil {
		return Key{}, err
	}
	if k.stoppedAt == nil && k.StopsAt != nil && !s.cfg.Now().Before(*k.StopsAt) {
		if _, err := db.Exec(`UPDATE access_keys SET stopped_at = stops_at WHERE id = ?`, k.ID); err != nil {
			return Key{}, err
		}
		k.stoppedAt = k.StopsAt
	}
	return k, nil
}

// Key says what a key may do, or ErrNoKey. It does not know the older keys that
// only the app does.
func (s *Store) Key(raw string) (Key, error) {
	k, err := s.keyBy(s.db, "digest", digest(raw))
	if errors.Is(err, ErrNotFound) {
		return Key{}, ErrNoKey
	}
	if err != nil {
		return Key{}, err
	}
	now := s.cfg.Now()
	if k.stoppedAt != nil {
		return Key{}, ended(k, *k.stoppedAt, now)
	}
	if k.LastUsedAt == nil || now.Sub(*k.LastUsedAt) >= time.Minute {
		// Only for the owner to see. A key still works when this can't be saved.
		_, _ = s.db.Exec(`UPDATE access_keys SET last_used_at = ? WHERE id = ?`, stamp(now), k.ID)
	}
	return k, nil
}

// Who says what any key may do, older ones included, or ErrNoKey. Caller says who
// has it too, for the key of all agents.
func (s *Store) Who(raw string) (Key, error) {
	k, err := s.who(raw)
	if err != nil || !k.endsWith(k.Project) {
		return k, err
	}
	// Its keys have stopped already. An older version beside this one may have made
	// another since: it doesn't know that the project is on its way out.
	p, err := FindProject(s.db, k.Project)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return Key{}, err
	}
	if p.Removing {
		return Key{}, &stoppedError{"The project of this key is being removed, and the key stops with it. Ask the owner if you still need access.", k.Access}
	}
	return k, nil
}

func (s *Store) who(raw string) (Key, error) {
	k, err := s.Key(raw)
	if err != ErrNoKey || s.cfg.Older == nil { // one that was stopped here is known here
		return k, err
	}
	if k, err = s.cfg.Older.Who(raw); err == nil && !k.Older {
		return Key{}, ErrNoKey // or it would pass for one from here
	}
	return k, err
}

func (s *Store) insertKey(tx *sql.Tx, k Key) (Key, string, error) {
	raw := s.cfg.Prefix + infix[k.Access] + random(24)
	k.ID, k.MadeAt, k.LastUsedAt = "key_"+random(12), s.cfg.Now().UTC(), nil
	project := k.Project
	if k.Shared {
		project = everybody
	}
	_, err := tx.Exec(`INSERT INTO access_keys (id, digest, access, project, holder, subject, made_by, made_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, k.ID, digest(raw), k.Access, project, k.Holder, k.Subject, k.MadeBy, stamp(k.MadeAt))
	return k, raw, err
}

// MakeOwnerKey makes a key for an owner's own device. This is the only time it is
// seen. by is who is making it. Agents have AgentKey.
func (s *Store) MakeOwnerKey(holder, by string) (k Key, raw string, err error) {
	return s.makeOwnerKey(Key{Holder: by, itself: true}, holder)
}

func (s *Store) makeOwnerKey(by Key, holder string) (k Key, raw string, err error) {
	if holder, err = CheckName("holder", holder); err != nil {
		return Key{}, "", err
	}
	err = s.tx(func(tx *sql.Tx) (err error) {
		if err := s.stillWorks(tx, by); err != nil {
			return err
		}
		k, raw, err = s.insertKey(tx, Key{Access: Owner, Holder: holder, MadeBy: by.Holder})
		return err
	})
	if err != nil {
		return Key{}, "", err
	}
	return k, raw, nil
}

// ReplaceKey gives a holder a new key and stops the old one. For the key of all
// agents there is NewAgentKey.
func (s *Store) ReplaceKey(id, by string) (k Key, raw string, err error) {
	return s.replaceKey(Key{Holder: by, itself: true}, id)
}

func (s *Store) replaceKey(by Key, id string) (k Key, raw string, err error) {
	err = s.tx(func(tx *sql.Tx) (err error) {
		if err := s.stillWorks(tx, by); err != nil {
			return err
		}
		old, err := s.liveKey(tx, id)
		if err != nil {
			return err
		}
		if old.Shared {
			return refuse("this is the key of all agents")
		}
		if err := s.stop(tx, id); err != nil {
			return err
		}
		old.MadeBy = by.Holder
		k, raw, err = s.insertKey(tx, old)
		return err
	})
	if err != nil {
		return Key{}, "", err
	}
	return k, raw, nil
}

// stillWorks checks the key a call came in with once more, inside the
// transaction that gives something out on its word: it may have been stopped
// since it was looked up. A key made here is known by its id, whatever else by
// says, and its row stays when it is stopped, so it never passes for one that is
// not from here. Those are the app's older keys, which the app looks up. One
// that nobody knows opens nothing, whatever else it says, and neither does one
// without an id. What the app does by itself has no key, and is marked.
func (s *Store) stillWorks(tx *sql.Tx, by Key) error {
	if by.itself {
		return nil
	}
	// This comes first: the keys of a project that is being removed are stopped
	// already, and the caller is told to try again. An app can have projects that
	// are not here, and they can't be removed here.
	for _, project := range by.projects() {
		if _, err := s.openProject(tx, project); err != nil && !errors.Is(err, ErrNotFound) {
			return err
		}
	}
	now, err := s.keyBy(tx, "id", by.ID)
	if errors.Is(err, ErrNotFound) {
		if by.Older && s.cfg.Older != nil {
			return s.cfg.Older.Works(tx, by)
		}
		return ErrNoKey
	}
	if err != nil {
		return err
	}
	switch {
	case now.stoppedAt != nil:
		return ended(now, *now.stoppedAt, s.cfg.Now())
	case now.Access != by.Access || now.Project != by.Project || now.Shared != by.Shared:
		return ErrNoKey
	case by.Agent == "":
		return nil
	}
	a, err := s.agent(tx, by.Agent)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return err
	}
	if slices.ContainsFunc(by.Apps, func(app string) bool { return !slices.Contains(a.Apps, app) }) {
		return refuse("your apps have changed since this call began. Look at GET /v1/me and try again")
	}
	return nil
}

func (s *Store) liveKey(tx *sql.Tx, id string) (Key, error) {
	k, err := s.keyBy(tx, "id", id)
	if err == nil && k.stoppedAt != nil {
		return Key{}, ErrNotFound
	}
	return k, err
}

func (s *Store) stop(tx *sql.Tx, id string) error {
	_, err := tx.Exec(`UPDATE access_keys SET stopped_at = ? WHERE id = ?`, stamp(s.cfg.Now()), id)
	return err
}

// Owners counts the owner keys that work, the older ones not included.
func Owners(q Querier) (n int, err error) {
	err = q.QueryRow(`SELECT COUNT(*) FROM access_keys WHERE access = 'owner' AND stopped_at IS NULL`).Scan(&n)
	return n, err
}

// owners counts every owner key that works, those from before too.
func (s *Store) owners(q Querier) (int, error) {
	n, err := Owners(q)
	if err != nil || s.cfg.Older == nil {
		return n, err
	}
	older, err := s.cfg.Older.Owners(q)
	return n + older, err
}

// RemoveKey stops a key, older ones included. It fails at the next request. It
// looks at who is left when the key is gone, whichever kind it was, and in the
// step that stops it: so of two that go at the same time the second stays.
func (s *Store) RemoveKey(id string) error {
	return s.tx(func(tx *sql.Tx) error {
		before, err := s.owners(tx)
		if err != nil {
			return err
		}
		_, err = s.liveKey(tx, id)
		if err == nil {
			err = s.stop(tx, id)
		} else if errors.Is(err, ErrNotFound) && s.cfg.Older != nil {
			err = s.cfg.Older.Stop(tx, id)
		}
		if err != nil {
			return err
		}
		left, err := s.owners(tx)
		if err == nil && left < 1 && before > 0 {
			return ErrLastOwner
		}
		return err
	})
}

// StopReports stops every key that can only report on subject, and what could
// still be collected for it. The app calls it when the subject is gone.
func (s *Store) StopReports(subject string) error {
	return s.tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`DELETE FROM access_requests WHERE access = 'report' AND subject = ?`, subject); err != nil {
			return err
		}
		_, err := tx.Exec(`UPDATE access_keys SET stopped_at = ? WHERE access = 'report' AND subject = ? AND stopped_at IS NULL`, stamp(s.cfg.Now()), subject)
		return err
	})
}

// Keys lists every key that works, older ones last.
func (s *Store) Keys() ([]Key, error) {
	rows, err := s.db.Query(`SELECT `+keyColumns+` FROM access_keys WHERE stopped_at IS NULL AND (stops_at IS NULL OR stops_at > ?) ORDER BY made_at, id`, stamp(s.cfg.Now()))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []Key{}
	for rows.Next() {
		k, err := scanKey(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, k)
	}
	if err := errors.Join(rows.Err(), rows.Close()); err != nil {
		return nil, err
	}
	for i := range out {
		if out[i], err = s.placed(out[i]); err != nil {
			return nil, err
		}
	}
	if s.cfg.Older == nil {
		return out, nil
	}
	older, err := s.cfg.Older.List()
	return append(out, older...), err
}

// placed says whose a report key's subject is.
func (s *Store) placed(k Key) (Key, error) {
	if k.Access != Report || k.Older || s.cfg.Whose == nil {
		return k, nil
	}
	var err error
	k.Project, err = s.cfg.Whose(k.Subject)
	return k, err
}

// ---- projects ----

// beingRemoved is whether a row of access_projects is on its way out. The time says
// for which project that is: an older version may have put another in its place.
const beingRemoved = `EXISTS (SELECT 1 FROM access_removals AS r WHERE r.project = access_projects.id AND r.added_at = access_projects.added_at)`

const selectProjects = `SELECT id, name, repo, added_at, ` + beingRemoved + ` FROM access_projects `

func scanProject(row interface{ Scan(...any) error }) (Project, error) {
	var (
		p     Project
		added string
	)
	err := row.Scan(&p.ID, &p.Name, &p.Repo, &added, &p.Removing)
	if err == nil {
		p.AddedAt, err = time.Parse(layout, added)
	}
	return p, err
}

// FindProject finds a project by its id, inside a transaction of the app's.
func FindProject(q Querier, id string) (Project, error) {
	p, err := scanProject(q.QueryRow(selectProjects+`WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Project{}, fmt.Errorf("no such project: %w", ErrNotFound)
	}
	return p, err
}

// openProject finds a project that something is to be given out for, inside the
// transaction that does so, and refuses one that is being removed. No sweep fits
// between this and what the transaction then writes: it comes after, and stops
// that too, or came before, and then the project is refused here.
func (s *Store) openProject(tx *sql.Tx, id string) (Project, error) {
	p, err := FindProject(tx, id)
	if err != nil {
		return Project{}, err
	}
	if p.Removing {
		return Project{}, ErrRemoving
	}
	return p, nil
}

type rowsQuerier interface {
	Query(query string, args ...any) (*sql.Rows, error)
}

// Projects lists every project.
func (s *Store) Projects() ([]Project, error) { return listProjects(s.db) }

func listProjects(q rowsQuerier) ([]Project, error) {
	rows, err := q.Query(selectProjects + `ORDER BY name, id`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []Project{}
	for rows.Next() {
		p, err := scanProject(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// AddProject adds a project with no keys yet.
func (s *Store) AddProject(id, name string) (p Project, err error) {
	id, name, err = checkProject(id, name)
	if err != nil {
		return Project{}, err
	}
	older, err := s.older()
	if err != nil {
		return Project{}, err
	}
	err = s.tx(func(tx *sql.Tx) (err error) {
		if _, err := s.openProject(tx, id); err == nil {
			return ErrExists
		} else if !errors.Is(err, ErrNotFound) {
			return err
		}
		p, err = s.addProject(tx, Project{ID: id, Name: name}, older)
		return err
	})
	if err != nil {
		return Project{}, err
	}
	return p, nil
}

func (s *Store) addProject(tx *sql.Tx, p Project, older []Key) (Project, error) {
	if err := nameFree(tx, p.ID, p.Name); err != nil {
		return Project{}, err
	}
	p.AddedAt = s.cfg.Now().UTC()
	if err := s.putProject(tx, p, older); err != nil {
		return Project{}, err
	}
	if s.cfg.Added != nil {
		if err := s.cfg.Added(tx, p); err != nil {
			return Project{}, err
		}
	}
	return p, nil
}

// putProject writes down a project that is new, in place of any that had its id.
// older are the app's keys that end if they were for that one.
func (s *Store) putProject(tx *sql.Tx, p Project, older []Key) error {
	if err := s.endProject(tx, p.ID, older); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM access_removals WHERE project = ?`, p.ID); err != nil { // that was the one before
		return err
	}
	_, err := tx.Exec(`INSERT INTO access_projects (id, name, repo, added_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET name = excluded.name, repo = excluded.repo, added_at = excluded.added_at`, p.ID, p.Name, p.Repo, stamp(p.AddedAt))
	return err
}

// older lists the app's keys from before. The app reads them its own way, which
// may need the one connection there is, so this comes before a transaction and
// not inside it. None are made any more, so none is missed in between.
func (s *Store) older() ([]Key, error) {
	if s.cfg.Older == nil {
		return nil, nil
	}
	return s.cfg.Older.List()
}

// endsWith reports whether a key is over when a project is. An owner's isn't, and
// one that reports goes with the thing it reports on, which may stay.
func (k Key) endsWith(project string) bool {
	return project != "" && k.Project == project && k.Access != Owner && k.Access != Report
}

// endProject ends all that anybody holds for an id: its own keys stop, those of
// older that are for it too, and no agent is registered for it any more. It is
// the end of a project that goes, and comes before one that is new.
func (s *Store) endProject(tx *sql.Tx, id string, older []Key) error {
	now := stamp(s.cfg.Now())
	if _, err := tx.Exec(`UPDATE access_keys SET stopped_at = ? WHERE project = ? AND stopped_at IS NULL`, now, id); err != nil {
		return err
	}
	for _, k := range older {
		if !k.endsWith(id) {
			continue
		}
		if err := s.cfg.Older.Stop(tx, k.ID); err != nil && !errors.Is(err, ErrNotFound) {
			return err
		}
	}
	_, err := tx.Exec(`DELETE FROM access_agent_apps WHERE project = ?`, id)
	return err
}

// Adopt takes in a project the app had before this, so that agents can
// register for it and its older keys are shown with it. Its owner knows it by its name, so
// that stays as it is, even if a new project could not have it. A project that
// is here already is left alone, so an app may do this at every start.
//
// AddedAt says which project it is, so the app gives the time it was handed when
// the project was added, to the nanosecond and in any zone. One that was added at
// another time is another project, which took the id while an older version of the
// app ran. The keys and agents of the one that was here end. So do those in
// Older that were made before the new one was added, or don't say when: Stop is
// called for each. What else the app has under the id is the new one's, and it
// is not told of that. Report keys go by their subject, so the app calls
// StopReports for each that is gone.
//
// One that is being removed is left alone too, and goes on being removed. Another
// that is to take its place waits until whoever is removing it is done, or dead.
func (s *Store) Adopt(p Project) error {
	if !ValidID(p.ID) {
		return refuse("project must be an id: %s", IDRule)
	}
	if p.AddedAt.IsZero() {
		return refuse("the project %s has to say when it was added. Without that it can't be told from another that had its id", p.ID)
	}
	older, err := s.older()
	if err != nil {
		return err
	}
	return s.tx(func(tx *sql.Tx) error {
		here, err := FindProject(tx, p.ID)
		switch {
		case errors.Is(err, ErrNotFound):
			// It was the app's alone until now, and so are the keys it gave out for it.
			return s.putProject(tx, p, nil)
		case err != nil:
			return err
		case here.AddedAt.Equal(p.AddedAt):
			return nil
		}
		if err := s.notInHand(tx, p.ID); err != nil {
			return err
		}
		return s.putProject(tx, p, slices.DeleteFunc(older, func(k Key) bool { return !k.MadeAt.Before(p.AddedAt) }))
	})
}

const (
	aliveEvery = 5 * time.Second
	aliveFor   = 30 * time.Second // several times the other, and still no long wait after a crash
)

// RemoveProject stops a project's keys, lets the app deal with its things, and
// forgets it. In the step that stops the keys it is written down that the project
// is on its way out. From then until it is gone nothing is given out for it, by any
// program with this database, so that none is left when the app is done.
//
// If the app can't let go, the project is there again, without keys, and can be
// removed again. If the program dies in between, nobody is left to say that. Then it
// stays on its way out, however often the server starts, until the owner removes it
// once more: what the app has of it is half gone, so nobody is to begin anything in it.
//
// One program at a time does this. Each says every few seconds that it is still
// there, and another may go on with it only when that has stopped for aliveFor.
func (s *Store) RemoveProject(id string) error {
	older, err := s.older()
	if err != nil {
		return err
	}
	token := random(12)
	err = s.tx(func(tx *sql.Tx) error {
		if _, err := FindProject(tx, id); err != nil {
			return err
		}
		if err := s.notInHand(tx, id); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT OR REPLACE INTO access_removals (project, added_at, token, alive_at)
			SELECT id, added_at, ?, ? FROM access_projects WHERE id = ?`, token, stamp(s.cfg.Now()), id); err != nil {
			return err
		}
		return s.endProject(tx, id, older)
	})
	if err != nil {
		return err
	}
	gone, rest := false, s.sayAlive(token)
	defer func() {
		rest()
		if !gone { // also when the app panics. If this can't be written down, it is as after a crash
			ctx, cancel := context.WithTimeout(context.Background(), aliveEvery)
			defer cancel()
			_, _ = s.db.ExecContext(ctx, `DELETE FROM access_removals WHERE token = ?`, token)
		}
	}()
	if s.cfg.Removed != nil {
		if err := s.cfg.Removed(id); err != nil {
			return err
		}
	}
	err = s.tx(func(tx *sql.Tx) error {
		if _, err := tx.Exec(`DELETE FROM access_projects WHERE (id, added_at) = (SELECT project, added_at FROM access_removals WHERE token = ?)`, token); err != nil {
			return err
		}
		done, err := tx.Exec(`DELETE FROM access_removals WHERE token = ?`, token)
		if err != nil {
			return err
		}
		if n, err := done.RowsAffected(); err != nil || n == 0 {
			return cmp.Or(err, ErrRemoving) // somebody else took it over, and sees to the rest
		}
		return nil
	})
	gone = err == nil
	return err
}

// notInHand is ErrRemoving while a program that is alive is removing a project. A
// time that is still to come counts for nothing: the clock was put back.
func (s *Store) notInHand(tx *sql.Tx, id string) error {
	var said string
	err := tx.QueryRow(`SELECT alive_at FROM access_removals WHERE project = ?`, id).Scan(&said)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	at, err := time.Parse(layout, said)
	if err != nil {
		return err
	}
	if s.cfg.Now().Sub(at).Abs() < aliveFor {
		return ErrRemoving
	}
	return nil
}

// sayAlive writes down, until rest is called, that this program is still removing a
// project. What can't be written once is written the next time.
func (s *Store) sayAlive(token string) (rest func()) {
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Go(func() {
		again := time.NewTicker(s.beat)
		defer again.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-again.C:
				_, _ = s.db.ExecContext(ctx, `UPDATE access_removals SET alive_at = ? WHERE token = ?`, stamp(s.cfg.Now()), token)
			}
		}
	})
	return func() { cancel(); wg.Wait() }
}

// ---- what people and agents type ----

// IDRule is what a project's id may be, in words.
const IDRule = "a lower-case letter or digit, then up to 63 lower-case letters, digits, dots, hyphens or underscores"

// ValidID reports whether id keeps to IDRule.
func ValidID(id string) bool {
	if id == "" || len(id) > 64 {
		return false
	}
	for i, r := range id {
		letter := r >= 'a' && r <= 'z' || r >= '0' && r <= '9'
		if !letter && (i == 0 || !strings.ContainsRune(".-_", r)) {
			return false
		}
	}
	return true
}

func checkProject(id, name string) (string, string, error) {
	id = strings.TrimSpace(id)
	if !ValidID(id) {
		return "", "", refuse("project must be an id: %s", IDRule)
	}
	if strings.TrimSpace(name) == "" {
		name = id
	}
	name, err := CheckName("name", name)
	return id, name, err
}
