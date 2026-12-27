package access

import (
	"cmp"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// olderTable is an app's keys from before the kit, in a table of its own beside
// the kit's, as the apps have them. It does what Older says and no more: that an
// owner is left is the kit's to see to. A key is its id.
type olderTable struct{ db *sql.DB }

const olderColumns = `SELECT id, access, project, made_at FROM older`

func scanOlder(row interface{ Scan(...any) error }) (Key, error) {
	k, made := Key{Older: true, Holder: "From before"}, sql.NullString{}
	err := row.Scan(&k.ID, &k.Access, &k.Project, &made)
	if err == nil && made.Valid {
		k.MadeAt, err = time.Parse(layout, made.String)
	}
	return k, err
}

func (o *olderTable) Who(raw string) (Key, error) {
	k, err := scanOlder(o.db.QueryRow(olderColumns+` WHERE id = ?`, raw))
	if errors.Is(err, sql.ErrNoRows) {
		return Key{}, ErrNoKey
	}
	return k, err
}

func (o *olderTable) List() (out []Key, err error) {
	rows, err := o.db.Query(olderColumns)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		k, err := scanOlder(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, k)
	}
	return out, rows.Err()
}

func (o *olderTable) Stop(tx *sql.Tx, id string) error {
	res, err := tx.Exec(`DELETE FROM older WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return cmp.Or(err, ErrNotFound)
	}
	return nil
}

func (o *olderTable) Owners(q Querier) (n int, err error) {
	err = q.QueryRow(`SELECT COUNT(*) FROM older WHERE access = 'owner'`).Scan(&n)
	return n, err
}

func (o *olderTable) Works(q Querier, k Key) error {
	now, err := scanOlder(q.QueryRow(olderColumns+` WHERE id = ?`, k.ID))
	if err != nil || now.Access != k.Access || now.Project != k.Project {
		return ErrNoKey
	}
	return nil
}

// openOlder is a server that has such a table.
func openOlder(t *testing.T, name string, connections int, change func(*Config)) *world {
	t.Helper()
	o := &olderTable{}
	w := openAt(t, name, connections, func(c *Config) {
		c.KeyFile, c.Older = filepath.Join(t.TempDir(), "keys"), o
		if change != nil {
			change(c)
		}
	})
	o.db = w.db
	_, err := w.db.Exec(`CREATE TABLE IF NOT EXISTS older (id TEXT PRIMARY KEY, access TEXT NOT NULL, project TEXT NOT NULL, made_at TEXT)`)
	w.must(err)
	return w
}

// before puts a key from before in it. A time that is zero is one the app doesn't say.
func (w *world) before(id, access, project string, made time.Time) string {
	w.Helper()
	var at any
	if !made.IsZero() {
		at = stamp(made)
	}
	_, err := w.db.Exec(`INSERT INTO older VALUES (?, ?, ?, ?)`, id, access, project, at)
	w.must(err)
	return id
}

// Whoever removes the last owner key locks everybody out, for good. It may be one
// from before, and on the day of an update it is. Those that go at the same time
// may go in two programs, the server and a command beside it.
func TestOneOwnerKeyIsAlwaysLeft(t *testing.T) {
	for what, d := range databases {
		for _, kinds := range []string{"older", "new", "older older", "older new", "new new", "older older new new"} {
			t.Run(what+", "+kinds, func(t *testing.T) {
				name := "file:" + filepath.Join(t.TempDir(), "app.db") + d.options
				w := openOlder(t, name, d.connections, nil)
				beside := w
				if d.connections > 1 {
					beside = openOlder(t, name, d.connections, nil)
				}
				raws, ids := map[string]string{}, []string{}
				for i, kind := range strings.Fields(kinds) {
					if kind == "older" {
						id := w.before(fmt.Sprint("older-", i), Owner, "", time.Time{})
						raws[id], ids = id, append(ids, id)
						continue
					}
					k, raw, err := w.MakeOwnerKey(fmt.Sprint("Mac ", i), "x")
					w.must(err)
					raws[k.ID], ids = raw, append(ids, k.ID)
				}
				var (
					wg     sync.WaitGroup
					errs   = make([]error, len(ids))
					kept   []string
					begins = make(chan struct{})
				)
				for i, id := range ids {
					wg.Go(func() {
						<-begins
						errs[i] = []*world{w, beside}[i%2].RemoveKey(id)
					})
				}
				close(begins)
				wg.Wait()
				for i, id := range ids {
					switch _, err := w.Who(raws[id]); {
					case err == nil:
						kept = append(kept, id)
						w.is(errs[i], ErrLastOwner)
					default:
						w.is(err, ErrNoKey)
						w.must(errs[i])
					}
				}
				if len(kept) != 1 {
					t.Fatalf("of %d owner keys %d are left", len(ids), len(kept))
				}
				w.is(w.RemoveKey(kept[0]), ErrLastOwner)

				// It can go once there is another, and any other key at any time.
				w.must(w.RemoveKey(w.before("reader", Read, "", time.Time{})))
				_, _, err := w.MakeOwnerKey("Another Mac", "x")
				w.must(err)
				w.must(w.RemoveKey(kept[0]))
				w.is(w.RemoveKey(kept[0]), ErrNotFound)
			})
		}
	}
}

func TestTheLastOwnerKeyIsRefusedInWords(t *testing.T) {
	w := openOlder(t, filepath.Join(t.TempDir(), "app.db"), 1, nil)
	mux := http.NewServeMux()
	w.Handle(mux)
	raw := w.before("older-owner", Owner, "", time.Time{})
	r := httptest.NewRequest("DELETE", "/v1/keys/older-owner", nil)
	r.Header.Set("Authorization", "Bearer "+raw)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, r)
	if rec.Code != 409 || !strings.Contains(rec.Body.String(), ErrLastOwner.Error()) {
		t.Errorf("got %d %s", rec.Code, rec.Body)
	}
}

// The owner's current sign-in can be one of the keys the app keeps itself.
// The two responses must identify the same row even with another owner present.
func TestOwnerSignInAmongOlderKeys(t *testing.T) {
	w := openOlder(t, filepath.Join(t.TempDir(), "app.db"), 1, nil)
	owner := w.before("primary", Owner, "", time.Time{})
	w.before("reader", Read, "", time.Time{})
	w.before("writer", Write, "", time.Time{})
	device, _, err := w.MakeOwnerKey("Tablet", "Owner")
	w.must(err)
	mux := http.NewServeMux()
	w.Handle(mux)
	get := func(path string, out any) {
		t.Helper()
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Authorization", "Bearer "+owner)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, r)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s: %d", path, rec.Code)
		}
		w.must(json.Unmarshal(rec.Body.Bytes(), out))
	}
	var me Key
	get("/v1/me", &me)
	if me.ID != "primary" || me.Access != Owner {
		t.Fatalf("unexpected sign-in: %+v", me)
	}
	var keys []Key
	get("/v1/keys", &keys)
	want := map[string]string{me.ID: Owner, device.ID: Owner, "reader": Read, "writer": Write}
	for _, k := range keys {
		wantOlder := k.ID != device.ID
		if access, ok := want[k.ID]; !ok || k.Access != access || k.Older != wantOlder || k.Shared {
			t.Errorf("unexpected row: %+v", k)
		}
		delete(want, k.ID)
	}
	if len(want) != 0 {
		t.Errorf("missing keys: %v", want)
	}
}

// The app keeps its older keys itself, and need not think of them when a project
// goes: they stop before it is told.
func TestAProjectsOlderKeysStopBeforeItGoes(t *testing.T) {
	var w *world
	full := errors.New("the disk is full")
	told := 0
	stopped, kept := []string{"shop-write", "shop-read", "shop-other"}, []string{"mail-write", "machine", "phone"}
	works := func(when string, raws []string, want error) {
		t.Helper()
		for _, raw := range raws {
			if _, err := w.calls(raw); !errors.Is(err, want) {
				t.Errorf("%s, %s: got %v, want %v", when, raw, err, want)
			}
		}
	}
	w = openOlder(t, filepath.Join(t.TempDir(), "app.db"), 1, func(c *Config) {
		c.Removed = func(string) error {
			told++
			works("while the app lets go", stopped, ErrNoKey)
			// An older version beside this one gives another out.
			works("while the app lets go", []string{w.before(fmt.Sprint("shop-late-", told), Write, "shop", w.now)}, ErrNoKey)
			works("while the app lets go", kept, nil)
			if told == 1 {
				return full
			}
			return nil
		}
	})
	w.must(add(w, "shop", "Shop"))
	w.must(add(w, "mail", "Mail"))
	for _, k := range []Key{
		{ID: "shop-write", Access: Write, Project: "shop"}, {ID: "shop-read", Access: Read, Project: "shop"}, {ID: "shop-other", Project: "shop"},
		{ID: "mail-write", Access: Write, Project: "mail"},
		{ID: "machine", Access: Report, Project: "shop"}, // it goes with its thing, which may be the owner's again
		{ID: "phone", Access: Owner},
	} {
		w.before(k.ID, k.Access, k.Project, w.now)
	}
	shared, raw, err := w.AgentKey(Write, "x")
	w.must(err)
	agent, err := w.register(shared, `["shop","mail"]`)
	w.must(err)

	// That it is being removed and that its keys stop is written down in one step.
	_, err = w.db.Exec(`CREATE TRIGGER broken BEFORE DELETE ON older BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`)
	w.must(err)
	if err := w.RemoveProject("shop"); err == nil || told != 0 {
		t.Errorf("it could not be written down (%v), and the app was told %d times", err, told)
	}
	_, err = w.db.Exec(`DROP TRIGGER broken`)
	w.must(err)
	works("when nothing came of it", append(stopped, kept...), nil)
	if k, err := w.calls(raw, AgentHeader, agent.Agent); err != nil || !k.MayChange("shop") || !k.MayChange("mail") {
		t.Errorf("when nothing came of it the agent is %+v, %v", k, err)
	}

	w.is(w.RemoveProject("shop"), full)
	if k, err := w.calls(raw, AgentHeader, agent.Agent); err != nil || k.MayChange("shop") || !k.MayChange("mail") {
		t.Errorf("then the agent is %+v, %v", k, err)
	}
	if projects, err := w.Projects(); err != nil || len(projects) != 2 {
		t.Errorf("projects %+v, %v", projects, err)
	}
	works("while it is only listed", stopped, ErrNoKey)
	w.must(w.RemoveProject("shop"))
	works("when it is gone", stopped, ErrNoKey)
	works("when it is gone", kept, nil)
}

// An older key says for which project it is by the id alone. When another project
// takes that, the key is not the new one's.
func TestAProjectInTheIDOfAnotherHasNoneOfItsOlderKeys(t *testing.T) {
	w := openOlder(t, filepath.Join(t.TempDir(), "app.db"), 1, nil)
	first, second := w.now, w.now.Add(time.Hour)
	for id, made := range map[string]time.Time{"first": first, "unsaid": {}, "second": second, "later": second.Add(time.Minute)} {
		w.before(id, Write, "shop", made)
	}
	w.before("mail", Write, "mail", first)
	left := func() []string {
		keys, err := w.Keys()
		w.must(err)
		out := []string{}
		for _, k := range keys {
			out = append(out, k.ID)
		}
		slices.Sort(out)
		return out
	}
	// The first time, and at each start: the project is the app's own, and so are its keys.
	for range 2 {
		w.must(w.Adopt(Project{ID: "shop", Name: "Shop", AddedAt: first.Add(time.Second)}))
		if got := left(); len(got) != 5 {
			t.Fatalf("taking a project in left %v", got)
		}
	}

	another := Project{ID: "shop", Name: "Another shop", AddedAt: second}
	_, err := w.db.Exec(`CREATE TRIGGER broken BEFORE UPDATE ON access_projects BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`)
	w.must(err)
	if err := w.Adopt(another); err == nil || len(left()) != 5 {
		t.Errorf("it could not be taken in (%v), and left %v", err, left())
	}
	_, err = w.db.Exec(`DROP TRIGGER broken`)
	w.must(err)
	for range 2 {
		w.must(w.Adopt(another))
		if got := left(); !slices.Equal(got, []string{"later", "mail", "second"}) {
			t.Errorf("the second project in the id has %v", got)
		}
	}

	// A project that is new here has none, whoever adds it.
	shared, _, err := w.AgentKey(Write, "x")
	w.must(err)
	w.before("books", Write, "books", second)
	w.must(add(w, "mail", "Mail"))
	_, err = w.register(shared, `[{"name":"Books"}]`)
	w.must(err)
	if got := left(); !slices.Equal(got, slices.Sorted(slices.Values([]string{"later", "second", shared.ID}))) {
		t.Errorf("new projects have %v", got)
	}
}
