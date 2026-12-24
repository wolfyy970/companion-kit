// Package access is who may use an app's server, and what they may do: its
// projects, the keys that act for them, and the requests that give an agent its
// key once the owner taps Allow. The contract is ../../contract/access.md.
//
// It keeps its own access_* tables in the app's SQLite database and names no
// app. The app says what its things are, and what one key may do to them.
package access

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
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
	ErrRemoving   = errors.New("that project is being removed. Try again in a moment")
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
	// Project is empty for an owner. A report key has none of its own: it goes
	// with its subject, so this is whose that is now.
	Project    string     `json:"project,omitempty"`
	Holder     string     `json:"holder"`            // who has it, such as "Claude on Mira's laptop"
	Subject    string     `json:"subject,omitempty"` // the one thing a report key is for
	MadeBy     string     `json:"made_by,omitempty"`
	MadeAt     time.Time  `json:"made_at"`
	LastUsedAt *time.Time `json:"last_used_at,omitempty"`
	// Older marks a key from before this model. Can says what it may do, and
	// Access is empty when none of the four fits: then only the app knows what
	// it opens, and none of the calls here do.
	Older bool   `json:"older,omitempty"`
	Can   string `json:"can,omitempty"`
}

// Sees reports whether a key may be shown anything at all.
func (k Key) Sees() bool { return k.Access == Read || k.Access == Write || k.Access == Owner }

// Changes reports whether a key may change anything at all. What a write key
// may change is up to the app: what belongs to its project.
func (k Key) Changes() bool { return k.Access == Write || k.Access == Owner }

// Project is who things and keys belong to.
type Project struct {
	ID      string    `json:"id"`
	Name    string    `json:"name"`
	AddedAt time.Time `json:"added_at"`
}

// Querier is one transaction, for a count that has to agree with it.
type Querier interface {
	QueryRow(query string, args ...any) *sql.Row
}

// Older is an app's keys from before this model. They keep working, with the
// powers they had, until the app has none left and drops this.
type Older interface {
	Who(raw string) (Key, error) // ErrNoKey when it is not one of them
	List() ([]Key, error)
	Stop(id string) error // ErrNotFound when it is not one of them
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
	// Removed says a project is going, its own keys already stopped. The app
	// decides what happens to its things, and calls StopReports for each it
	// lets go of. Nobody is given anything for the project until this returns.
	// After an error the project is still there, without keys, and the owner can
	// remove it again: so this may find its work half done.
	Removed func(project string) error
	// Asked says that somebody is waiting for the owner.
	Asked func(Request)
	// ThroughProxy lets a request for a key come through a proxy, which has to
	// say who it is for in X-Forwarded-For. Without it only somebody who
	// reaches the server directly may ask.
	ThroughProxy bool
}

// Store is one app's projects, keys and requests.
type Store struct {
	db  *sql.DB
	cfg Config

	mu       sync.Mutex
	polled   map[string]time.Time // when each request was last asked about
	removing map[string]bool      // the projects that are being removed: see RemoveProject
	tries    tries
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
);`

// Open sets up the tables in the app's database.
func Open(db *sql.DB, cfg Config) (*Store, error) {
	if cfg.App == "" || cfg.Prefix == "" {
		return nil, errors.New("access: the app needs a name and a prefix")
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
	return &Store{db: db, cfg: cfg, polled: map[string]time.Time{}, removing: map[string]bool{}}, nil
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

const keyColumns = `id, access, project, holder, subject, made_by, made_at, last_used_at`

func scanKey(row interface{ Scan(...any) error }) (Key, error) {
	var (
		k    Key
		made string
		used sql.NullString
	)
	if err := row.Scan(&k.ID, &k.Access, &k.Project, &k.Holder, &k.Subject, &k.MadeBy, &made, &used); err != nil {
		return Key{}, err
	}
	var err error
	if k.MadeAt, err = time.Parse(layout, made); err != nil {
		return Key{}, err
	}
	if used.Valid {
		t, err := time.Parse(layout, used.String)
		if err != nil {
			return Key{}, err
		}
		k.LastUsedAt = &t
	}
	return k, nil
}

// Key says what a key may do, or ErrNoKey. It does not know the older keys.
func (s *Store) Key(raw string) (Key, error) {
	k, err := scanKey(s.db.QueryRow(`SELECT `+keyColumns+` FROM access_keys WHERE digest = ? AND stopped_at IS NULL`, digest(raw)))
	if errors.Is(err, sql.ErrNoRows) {
		return Key{}, ErrNoKey
	}
	if err != nil {
		return Key{}, err
	}
	now := s.cfg.Now()
	if k.LastUsedAt == nil || now.Sub(*k.LastUsedAt) >= time.Minute {
		// Only for the owner to see. A key still works when this can't be saved.
		_, _ = s.db.Exec(`UPDATE access_keys SET last_used_at = ? WHERE id = ?`, stamp(now), k.ID)
	}
	return k, nil
}

// Who says what any key may do, older ones included, or ErrNoKey.
func (s *Store) Who(raw string) (Key, error) {
	k, err := s.Key(raw)
	if errors.Is(err, ErrNoKey) && s.cfg.Older != nil {
		return s.cfg.Older.Who(raw)
	}
	return k, err
}

func (s *Store) insertKey(tx *sql.Tx, k Key) (Key, string, error) {
	raw := s.cfg.Prefix + infix[k.Access] + random(24)
	k.ID, k.MadeAt, k.LastUsedAt = "key_"+random(12), s.cfg.Now().UTC(), nil
	_, err := tx.Exec(`INSERT INTO access_keys (id, digest, access, project, holder, subject, made_by, made_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, k.ID, digest(raw), k.Access, k.Project, k.Holder, k.Subject, k.MadeBy, stamp(k.MadeAt))
	return k, raw, err
}

// MakeKey makes a read, write or owner key. This is the only time it is seen.
// by is who is making it.
func (s *Store) MakeKey(access, project, holder, by string) (k Key, raw string, err error) {
	return s.makeKey(Key{Holder: by}, access, project, holder)
}

func (s *Store) makeKey(by Key, access, project, holder string) (k Key, raw string, err error) {
	if holder, err = CheckName("holder", holder); err != nil {
		return Key{}, "", err
	}
	switch {
	case access == Owner && project != "":
		return Key{}, "", refuse("an owner key has no project")
	case access != Read && access != Write && access != Owner:
		return Key{}, "", refuse("access must be read, write or owner")
	}
	err = s.tx(func(tx *sql.Tx) (err error) {
		if err := s.stillWorks(tx, by); err != nil {
			return err
		}
		if access != Owner {
			if _, err := s.openProject(tx, project); err != nil {
				return err
			}
		}
		k, raw, err = s.insertKey(tx, Key{Access: access, Project: project, Holder: holder, MadeBy: by.Holder})
		return err
	})
	if err != nil {
		return Key{}, "", err
	}
	return k, raw, nil
}

// ReplaceKey gives a holder a new key and stops the old one.
func (s *Store) ReplaceKey(id, by string) (k Key, raw string, err error) {
	return s.replaceKey(Key{Holder: by}, id)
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
// not from here. Those are the app's older keys, which the app looks up, and
// what the app does by itself, which has no key.
func (s *Store) stillWorks(tx *sql.Tx, by Key) error {
	// This comes first: the keys of a project that is being removed are stopped
	// already, and the caller is told to try again. An app can have projects that
	// are not here, and they can't be removed here.
	if _, err := s.openProject(tx, by.Project); err != nil && !errors.Is(err, ErrNotFound) {
		return err
	}
	var (
		access, project string
		works           bool
	)
	err := tx.QueryRow(`SELECT access, project, stopped_at IS NULL FROM access_keys WHERE id = ?`, by.ID).Scan(&access, &project, &works)
	if errors.Is(err, sql.ErrNoRows) {
		if by.Older && s.cfg.Older != nil {
			return s.cfg.Older.Works(tx, by)
		}
		return nil
	}
	if err != nil {
		return err
	}
	if !works || access != by.Access || project != by.Project {
		return ErrNoKey
	}
	return nil
}

func (s *Store) liveKey(tx *sql.Tx, id string) (Key, error) {
	k, err := scanKey(tx.QueryRow(`SELECT `+keyColumns+` FROM access_keys WHERE id = ? AND stopped_at IS NULL`, id))
	if errors.Is(err, sql.ErrNoRows) {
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

// RemoveKey stops a key, older ones included. It fails at the next request.
func (s *Store) RemoveKey(id string) error {
	err := s.tx(func(tx *sql.Tx) error {
		k, err := s.liveKey(tx, id)
		if err != nil {
			return err
		}
		if k.Access == Owner {
			owners, err := Owners(tx)
			if err != nil {
				return err
			}
			if s.cfg.Older != nil {
				n, err := s.cfg.Older.Owners(tx)
				if err != nil {
					return err
				}
				owners += n
			}
			if owners <= 1 {
				return ErrLastOwner
			}
		}
		return s.stop(tx, id)
	})
	if errors.Is(err, ErrNotFound) && s.cfg.Older != nil {
		return s.cfg.Older.Stop(id)
	}
	return err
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
	rows, err := s.db.Query(`SELECT ` + keyColumns + ` FROM access_keys WHERE stopped_at IS NULL ORDER BY made_at, id`)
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

// FindProject finds a project by its id, inside a transaction of the app's.
func FindProject(q Querier, id string) (Project, error) {
	var (
		p     Project
		added string
	)
	err := q.QueryRow(`SELECT id, name, added_at FROM access_projects WHERE id = ?`, id).Scan(&p.ID, &p.Name, &added)
	if errors.Is(err, sql.ErrNoRows) {
		return Project{}, fmt.Errorf("no such project: %w", ErrNotFound)
	}
	if err != nil {
		return Project{}, err
	}
	p.AddedAt, err = time.Parse(layout, added)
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
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.removing[id] {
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
	rows, err := q.Query(`SELECT id, name, added_at FROM access_projects ORDER BY name, id`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []Project{}
	for rows.Next() {
		var (
			p     Project
			added string
		)
		if err := rows.Scan(&p.ID, &p.Name, &added); err != nil {
			return nil, err
		}
		if p.AddedAt, err = time.Parse(layout, added); err != nil {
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
	err = s.tx(func(tx *sql.Tx) (err error) {
		if _, err := s.openProject(tx, id); err == nil {
			return ErrExists
		} else if !errors.Is(err, ErrNotFound) {
			return err
		}
		p, err = s.addProject(tx, id, name)
		return err
	})
	if err != nil {
		return Project{}, err
	}
	return p, nil
}

func (s *Store) addProject(tx *sql.Tx, id, name string) (Project, error) {
	if err := nameFree(tx, id, name); err != nil {
		return Project{}, err
	}
	p := Project{ID: id, Name: name, AddedAt: s.cfg.Now().UTC()}
	if err := s.putProject(tx, p); err != nil {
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
func (s *Store) putProject(tx *sql.Tx, p Project) error {
	if err := s.endProject(tx, p.ID); err != nil {
		return err
	}
	_, err := tx.Exec(`INSERT INTO access_projects (id, name, added_at) VALUES (?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET name = excluded.name, added_at = excluded.added_at`, p.ID, p.Name, stamp(p.AddedAt))
	return err
}

// endProject ends all that anybody holds for an id: the keys stop, and the
// requests are over. It is the end of a project that goes, and comes before one
// that is new: whoever still waits for the id then asked for another project,
// and the owner may have that one on the screen. They can ask again, and the
// owner is shown the project that is there.
func (s *Store) endProject(tx *sql.Tx, id string) error {
	now := stamp(s.cfg.Now())
	if _, err := tx.Exec(`UPDATE access_keys SET stopped_at = ? WHERE project = ? AND stopped_at IS NULL`, now, id); err != nil {
		return err
	}
	// By its state and not by a time, so that a clock put back can't revive one.
	// Every version of the kit takes "collected" for a request that is over. One
	// that was refused is over too, and its asker goes on hearing that it was.
	_, err := tx.Exec(`UPDATE access_requests SET state = 'collected' WHERE project = ? AND state IN ('waiting', 'allowed')`, id)
	return err
}

// Adopt takes in a project the app had before this, so that keys can be asked
// for and its older ones are shown with it. Its owner knows it by its name, so
// that stays as it is, even if a new project could not have it. A project that
// is here already is left alone, so an app may do this at every start.
//
// AddedAt says which project it is, so the app gives the time it was handed when
// the project was added, to the nanosecond and in any zone. One that was added at
// another time is another project, which took the id while an older version of the
// app ran. The keys and requests of the one that was here end, and the app is not
// told: what it has under the id is the new one's. Report keys go by their
// subject, so the app calls StopReports for each that is gone.
func (s *Store) Adopt(p Project) error {
	if !ValidID(p.ID) {
		return refuse("project must be an id: %s", IDRule)
	}
	if p.AddedAt.IsZero() {
		return refuse("the project %s has to say when it was added. Without that it can't be told from another that had its id", p.ID)
	}
	return s.tx(func(tx *sql.Tx) error {
		here, err := s.openProject(tx, p.ID)
		if err != nil && !errors.Is(err, ErrNotFound) {
			return err
		}
		if err == nil && here.AddedAt.Equal(p.AddedAt) {
			return nil
		}
		return s.putProject(tx, p)
	})
}

// RemoveProject stops a project's keys, lets the app deal with its things, and
// forgets it. From before the keys stop until the project is gone, nothing is
// given out for it, so that none is left when the app is done.
//
// If the app can't let go, or the server dies in between, the project is still
// there, without keys, and can be removed again. That it was being removed is
// not in the database: a server that starts has nothing in hand.
func (s *Store) RemoveProject(id string) error {
	if !s.startRemoving(id) {
		return ErrRemoving
	}
	defer s.doneRemoving(id)
	err := s.tx(func(tx *sql.Tx) error {
		if _, err := FindProject(tx, id); err != nil {
			return err
		}
		return s.endProject(tx, id)
	})
	if err != nil {
		return err
	}
	if s.cfg.Removed != nil {
		if err := s.cfg.Removed(id); err != nil {
			return err
		}
	}
	_, err = s.db.Exec(`DELETE FROM access_projects WHERE id = ?`, id)
	return err
}

// startRemoving reports false when somebody is removing the project already.
func (s *Store) startRemoving(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.removing[id] {
		return false
	}
	s.removing[id] = true
	return true
}

func (s *Store) doneRemoving(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.removing, id)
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
