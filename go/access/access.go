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
	// Whose says which project a report key's subject belongs to now. Empty is
	// the owner. A subject that moves takes its keys with it.
	Whose func(subject string) (project string, err error)
	// Added says a project is new, for an app that keeps more about each. It is
	// part of the same transaction: an error leaves the project out.
	Added func(tx *sql.Tx, p Project) error
	// Removed says a project is going, its own keys already stopped. The app
	// decides what happens to its things, and calls StopReports for each it
	// lets go of.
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

	mu     sync.Mutex
	polled map[string]time.Time // when each request was last asked about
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
);`

// Open sets up the tables in the app's database.
func Open(db *sql.DB, cfg Config) (*Store, error) {
	if cfg.App == "" || cfg.Prefix == "" {
		return nil, errors.New("access: the app needs a name and a prefix")
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if _, err := db.Exec(schema); err != nil {
		return nil, fmt.Errorf("access: set up tables: %w", err)
	}
	return &Store{db: db, cfg: cfg, polled: map[string]time.Time{}}, nil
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

func (s *Store) tx(do func(*sql.Tx) error) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }() // does nothing after a commit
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
		if access != Owner {
			if _, err := FindProject(tx, project); err != nil {
				return err
			}
		}
		k, raw, err = s.insertKey(tx, Key{Access: access, Project: project, Holder: holder, MadeBy: by})
		return err
	})
	if err != nil {
		return Key{}, "", err
	}
	return k, raw, nil
}

// ReplaceKey gives a holder a new key and stops the old one.
func (s *Store) ReplaceKey(id, by string) (k Key, raw string, err error) {
	err = s.tx(func(tx *sql.Tx) (err error) {
		old, err := s.liveKey(tx, id)
		if err != nil {
			return err
		}
		if err := s.stop(tx, id); err != nil {
			return err
		}
		old.MadeBy = by
		k, raw, err = s.insertKey(tx, old)
		return err
	})
	if err != nil {
		return Key{}, "", err
	}
	return k, raw, nil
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
		if _, err := FindProject(tx, id); err == nil {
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
	if err := s.insertProject(tx, p); err != nil {
		return Project{}, err
	}
	if s.cfg.Added != nil {
		if err := s.cfg.Added(tx, p); err != nil {
			return Project{}, err
		}
	}
	return p, nil
}

// insertProject writes a new project down. Nothing from before it is its own. A
// key left over under its id stops. Whoever still waits for that id asked for
// another project, and the owner may have that one on the screen, so their
// request has run out. They can ask again, and are then shown as this one's.
func (s *Store) insertProject(tx *sql.Tx, p Project) error {
	if err := s.stopProject(tx, p.ID); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE access_requests SET expires_at = asked_at WHERE project = ? AND state IN ('waiting', 'allowed')`, p.ID); err != nil {
		return err
	}
	_, err := tx.Exec(`INSERT INTO access_projects (id, name, added_at) VALUES (?, ?, ?)`, p.ID, p.Name, stamp(p.AddedAt))
	return err
}

// stopProject stops a project's keys.
func (s *Store) stopProject(tx *sql.Tx, id string) error {
	_, err := tx.Exec(`UPDATE access_keys SET stopped_at = ? WHERE project = ? AND stopped_at IS NULL`, stamp(s.cfg.Now()), id)
	return err
}

// endProject stops a project's keys and drops its requests.
func (s *Store) endProject(tx *sql.Tx, id string) error {
	if err := s.stopProject(tx, id); err != nil {
		return err
	}
	_, err := tx.Exec(`DELETE FROM access_requests WHERE project = ?`, id)
	return err
}

// Adopt takes in a project the app had before this, so that keys can be asked
// for and its older ones are shown with it. Its owner knows it by its name, so
// that stays as it is, even if a new project could not have it. A project that
// is here already is left alone, so an app may do this at every start.
//
// One that was added at another time is another project, which took the id while
// an older version of the app ran. The keys and requests of the one that was
// here end, and the app is not told: what it has under the id is the new one's.
// Report keys go by their subject, so the app calls StopReports for each that
// is gone.
func (s *Store) Adopt(p Project) error {
	if !ValidID(p.ID) {
		return refuse("project must be an id: %s", IDRule)
	}
	return s.tx(func(tx *sql.Tx) error {
		here, err := FindProject(tx, p.ID)
		if errors.Is(err, ErrNotFound) {
			return s.insertProject(tx, p)
		}
		if err != nil || sameTime(here.AddedAt, p.AddedAt) {
			return err
		}
		if err := s.endProject(tx, p.ID); err != nil {
			return err
		}
		_, err = tx.Exec(`UPDATE access_projects SET name = ?, added_at = ? WHERE id = ?`, p.Name, stamp(p.AddedAt), p.ID)
		return err
	})
}

// sameTime reports whether an app and the kit wrote down the same moment. The
// app may keep it to the second, cut off or rounded, and nobody adds a project,
// removes it and adds another within one. A time that is not known tells nothing.
func sameTime(a, b time.Time) bool {
	return a.IsZero() || b.IsZero() || a.Sub(b).Abs() < time.Second
}

// RemoveProject stops a project's keys, lets the app deal with its things, and
// forgets it.
func (s *Store) RemoveProject(id string) error {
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
	return s.tx(func(tx *sql.Tx) error {
		// Somebody may have got a key while the app was busy.
		if err := s.endProject(tx, id); err != nil {
			return err
		}
		_, err := tx.Exec(`DELETE FROM access_projects WHERE id = ?`, id)
		return err
	})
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
