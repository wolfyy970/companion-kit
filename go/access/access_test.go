package access

import (
	"database/sql"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

type world struct {
	*testing.T
	*Store
	now time.Time
}

func open(t *testing.T, change func(*Config)) *world {
	t.Helper()
	return openAt(t, filepath.Join(t.TempDir(), "app.db"), 1, change)
}

// openAt opens a database that may be there already, as an app would.
func openAt(t *testing.T, name string, connections int, change func(*Config)) *world {
	t.Helper()
	db, err := sql.Open("sqlite", name)
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(connections)
	t.Cleanup(func() { _ = db.Close() })
	w := &world{T: t, now: time.Date(2026, 3, 4, 9, 41, 0, 0, time.UTC)}
	cfg := Config{App: "Notes", Prefix: "nt", KeyFile: name + "-keys", Now: func() time.Time { return w.now }}
	if change != nil {
		change(&cfg)
	}
	if w.Store, err = Open(db, cfg); err != nil {
		t.Fatal(err)
	}
	return w
}

// oldKey is a key with a project of its own, as they were made before agents had
// one between them.
func (w *world) oldKey(access, project, holder, by string) (k Key, raw string, err error) {
	if access == Owner {
		return w.MakeOwnerKey(holder, by)
	}
	err = w.tx(func(tx *sql.Tx) (err error) {
		if _, err := w.openProject(tx, project); err != nil {
			return err
		}
		k, raw, err = w.insertKey(tx, Key{Access: access, Project: project, Holder: holder, MadeBy: by})
		return err
	})
	return k, raw, err
}

// writer is a key that changes what belongs to a project, which is added if it
// isn't here.
func (w *world) writer(project string) Key {
	w.Helper()
	if _, err := FindProject(w.db, project); err != nil {
		_, err := w.AddProject(project, project)
		w.must(err)
	}
	k, _, err := w.oldKey(Write, project, "Claude", "Owner")
	w.must(err)
	return k
}

func (w *world) must(err error) {
	w.Helper()
	if err != nil {
		w.Fatal(err)
	}
}

func (w *world) is(err, want error) {
	w.Helper()
	if !errors.Is(err, want) {
		w.Errorf("got %v, want %v", err, want)
	}
}

// The owner goes by the name, so nobody gets one that can be taken for another.
// Every alphabet is as good as any other.
func TestNoProjectPassesForAnother(t *testing.T) {
	w := open(t, nil)
	for id, name := range map[string]string{"shop": "Shop", "ai": "AI tools", "store": "\u043c\u0430\u0433\u0430\u0437\u0438\u043d", "books": "\u06a9\u062a\u0627\u0628\u200c\u0647\u0627", "love": "Shop \u2764\ufe0f"} {
		_, err := w.AddProject(id, name)
		w.must(err)
	}
	for what, name := range map[string]string{
		"capitals":                     "SHOP",
		"two spaces":                   "AI  tools",
		"a Cyrillic letter":            "Sh\u043ep",
		"a Cyrillic capital":           "\u0405hop",
		"a Greek letter":               "Sh\u03bfp",
		"wide letters":                 "\uff33\uff48\uff4f\uff50",
		"a small l for a capital I":    "Al tools",
		"a joiner between letters":     "Sh\u200dop",
		"another alphabet's lookalike": "MA\u0413A3\u0418\u041d",
		"a word without its joiner":    "\u06a9\u062a\u0627\u0628\u0647\u0627",
		"the heart without its colour": "Shop \u2764",
	} {
		var input *InputError
		if _, err := w.AddProject("other", name); !errors.As(err, &input) {
			t.Errorf("%s: %q was added (%v)", what, name, err)
		}
	}
	for i, name := range []string{"Shop 2", "Shops", "Caf\u00e9", "\u5e97", "\u0645\u062a\u062c\u0631", "\u0926\u0941\u0915\u093e\u0928", "\u039c\u03b1\u03b3\u03b1\u03b6\u03af", "\uc0c1\uc810", "\U0001f469\u200d\U0001f4bb"} {
		if _, err := w.AddProject(fmt.Sprintf("fine-%d", i), name); err != nil {
			t.Errorf("%q: %v", name, err)
		}
	}
}

// Whoever had a report key made, it is its subject's.
func TestAReportKeyGoesWhereItsSubjectGoes(t *testing.T) {
	whose := map[string]string{"backup": "shop"}
	w := open(t, func(c *Config) { c.Whose = func(id string) (string, error) { return whose[id], nil } })
	for _, id := range []string{"shop", "mail"} {
		_, err := w.AddProject(id, id)
		w.must(err)
	}
	secret, err := w.AllowReport(w.writer("shop"), "backup", "Backup")
	w.must(err)
	k, raw, err := w.Collect(secret)
	w.must(err)
	if k.Project != "shop" {
		t.Errorf("collected for %q", k.Project)
	}
	listed := func() string {
		keys, err := w.Keys()
		w.must(err)
		keys = slices.DeleteFunc(keys, func(k Key) bool { return k.Access != Report })
		if len(keys) != 1 {
			t.Fatalf("the owner is shown %+v", keys)
		}
		return keys[0].Project
	}
	for _, now := range []string{"mail", "", "shop"} {
		whose["backup"] = now
		if got := listed(); got != now {
			t.Errorf("it is shown under %q, and its subject is with %q", got, now)
		}
	}
	whose["backup"] = "mail"
	w.must(w.RemoveProject("shop"))
	_, err = w.Key(raw)
	w.must(err)
}

// A project from before keeps the name its owner knows, and works like any.
func TestAProjectFromBeforeIsTakenIn(t *testing.T) {
	w := open(t, nil)
	long := strings.Repeat("Shop ", 20) + "\u200f"
	before := time.Date(2020, 1, 2, 3, 4, 5, 6, time.FixedZone("x", 3600))
	for range 2 { // at every start
		w.must(w.Adopt(Project{ID: "shop", Name: long, AddedAt: before}))
		w.must(w.Adopt(Project{ID: "twin", Name: long, AddedAt: before}))
		w.must(w.Adopt(Project{ID: "shop", Name: "Another name", AddedAt: before}))
	}
	projects, err := w.Projects()
	w.must(err)
	if len(projects) != 2 || projects[0].Name != long || projects[1].Name != long || !projects[0].AddedAt.Equal(before) {
		t.Fatalf("taken in as %+v", projects)
	}
	shared, _, err := w.AgentKey(Write, "Owner")
	w.must(err)
	if k, err := w.register(shared, `["shop"]`); err != nil || !k.MayChange("shop") {
		t.Errorf("registered for it as %+v, %v", k, err)
	}
	w.must(w.RemoveProject("shop"))
	var input *InputError
	if err := w.Adopt(Project{ID: "Not an id", Name: "x"}); !errors.As(err, &input) {
		t.Errorf("a project nobody could register for: %v", err)
	}
}

// An owner who goes back to an older version of the app, removes a project there
// and adds another under its id, leaves the kit with the first. Nobody who was
// let into that one gets into the second.
func TestAProjectInTheIDOfAnotherHasNoneOfItsKeys(t *testing.T) {
	var gone []string
	w := open(t, func(c *Config) { c.Removed = func(id string) error { gone = append(gone, id); return nil } })
	key := func(access, project string) string {
		_, raw, err := w.oldKey(access, project, "Claude", "Owner")
		w.must(err)
		return raw
	}
	first, mail := Project{ID: "shop", Name: "Shop", AddedAt: w.now}, Project{ID: "mail", Name: "Mail", AddedAt: w.now}
	for _, p := range []Project{first, mail} {
		w.must(w.Adopt(p))
	}
	stop, keep := []string{key(Write, "shop"), key(Read, "shop")}, []string{key(Write, "mail"), key(Owner, "")}
	shared, all, err := w.AgentKey(Write, "Owner")
	w.must(err)
	agent, err := w.register(shared, `["shop","mail"]`)
	w.must(err)
	works := func(raws []string, want error) {
		t.Helper()
		for _, raw := range raws {
			_, err := w.Key(raw)
			w.is(err, want)
		}
	}

	w.now = w.now.Add(time.Minute)
	second := Project{ID: "shop", Name: "Another shop", AddedAt: w.now}
	// It is one step: when the last of it fails, nothing has changed.
	_, err = w.db.Exec(`CREATE TRIGGER broken BEFORE UPDATE ON access_projects BEGIN SELECT RAISE(ABORT, 'the disk is full'); END`)
	w.must(err)
	if err := w.Adopt(second); err == nil {
		t.Error("it could not be taken in, and nobody was told")
	}
	works(stop, nil)
	_, err = w.db.Exec(`DROP TRIGGER broken`)
	w.must(err)

	w.must(w.Adopt(second))
	works(stop, ErrNoKey)
	works(keep, nil)
	if k, err := w.calls(all, AgentHeader, agent.Agent); err != nil || k.MayChange("shop") || !k.MayChange("mail") {
		t.Errorf("an agent that was registered for the first is %+v, %v", k, err)
	}
	if projects, err := w.Projects(); err != nil || len(projects) != 2 || projects[0] != second {
		t.Errorf("taken in as %+v, %v", projects, err)
	}
	if len(gone) != 0 {
		t.Errorf("the app was told to let go of %v, which is the second one's now", gone)
	}

	again := []string{key(Write, "shop")}
	w.must(w.Adopt(second)) // at the next start
	works(again, nil)
}

// What comes under an id is the same project only if it was added at the very
// same moment, in whatever zone the app writes that down.
func TestAProjectIsTheSameByItsExactTime(t *testing.T) {
	at := time.Date(2026, 3, 4, 9, 41, 7, 987654320, time.UTC)
	written, err := time.Parse(time.RFC3339Nano, at.In(time.FixedZone("x", 20700)).Format(time.RFC3339Nano))
	if err != nil {
		t.Fatal(err)
	}
	for what, x := range map[string]struct {
		time time.Time
		same bool
	}{
		"as it is":                      {at, true},
		"in another zone":               {at.In(time.FixedZone("x", -5*3600)), true},
		"as text, in the app's own":     {written, true},
		"a nanosecond later":            {at.Add(1), false},
		"a nanosecond before":           {at.Add(-1), false},
		"in the same microsecond":       {at.Truncate(time.Microsecond), false},
		"in the same second":            {at.Truncate(time.Second), false},
		"in the second it's nearest to": {at.Round(time.Second), false},
	} {
		w := open(t, nil)
		w.must(w.Adopt(Project{ID: "shop", Name: "Shop", AddedAt: at}))
		_, raw, err := w.oldKey(Write, "shop", "Claude", "Owner")
		w.must(err)
		w.must(w.Adopt(Project{ID: "shop", Name: "Shop", AddedAt: x.time}))
		wantKey := error(nil)
		if !x.same {
			wantKey = ErrNoKey
		}
		if _, err := w.Key(raw); !errors.Is(err, wantKey) {
			t.Errorf("%s: the key: %v, want %v", what, err, wantKey)
		}
	}
}

// Without its time nobody can say whether a project is the one that is here.
func TestAProjectWithoutATimeIsNotTakenIn(t *testing.T) {
	w := open(t, nil)
	refused := func() {
		t.Helper()
		var input *InputError
		if err := w.Adopt(Project{ID: "shop", Name: "Shop"}); !errors.As(err, &input) || !strings.Contains(err.Error(), "when it was added") {
			t.Errorf("without a time: %v", err)
		}
	}
	refused()
	if projects, err := w.Projects(); err != nil || len(projects) != 0 {
		t.Errorf("projects %v, %v", projects, err)
	}
	w.must(w.Adopt(Project{ID: "shop", Name: "Shop", AddedAt: w.now}))
	_, raw, err := w.oldKey(Write, "shop", "Claude", "Owner")
	w.must(err)
	refused()
	_, err = w.Key(raw)
	w.must(err)
}

// An app that keeps more about a project hears of it before anybody can use it.
func TestTheAppIsToldOfANewProject(t *testing.T) {
	var told []Project
	var full error
	w := open(t, func(c *Config) {
		c.Added = func(tx *sql.Tx, p Project) error {
			if found, err := FindProject(tx, p.ID); err != nil || found != p {
				t.Errorf("told of %+v, and the transaction has %+v, %v", p, found, err)
			}
			told = append(told, p)
			return full
		}
	})
	_, err := w.AddProject("shop", "Shop")
	w.must(err)
	shared, _, err := w.AgentKey(Write, "Owner")
	w.must(err)
	for range 2 { // the second time it is there already
		_, err = w.register(shared, `[{"name":"Mail"}]`)
		w.must(err)
	}
	w.must(w.Adopt(Project{ID: "old", Name: "Old", AddedAt: w.now}))
	if len(told) != 2 || told[0].ID != "shop" || told[1].ID != "mail" || told[1].Name != "Mail" {
		t.Errorf("told of %+v", told)
	}

	full = errors.New("the disk is full")
	_, err = w.AddProject("late", "Late")
	w.is(err, full)
	_, err = w.register(shared, `[{"name":"Later still"}]`)
	w.is(err, full)
	projects, err := w.Projects()
	w.must(err)
	if len(projects) != 3 {
		t.Errorf("a project the app could not keep is there: %+v", projects)
	}
}

func TestTheGuideSaysWhereToKeepTheKey(t *testing.T) {
	if g := open(t, nil).Guide("http://notes"); !strings.Contains(g, "`~/.notes/agent.key`") {
		t.Errorf("without a folder: %s", g)
	}
	g := open(t, func(c *Config) { c.Folder = "~/.notes-keys" }).Guide("http://notes")
	if strings.Contains(g, "~/.notes/") || !strings.Contains(g, "`~/.notes-keys/agent.key`") {
		t.Errorf("with one: %s", g)
	}
	if left := regexp.MustCompile(`\{(app|base|folder|key_env|can_[a-z]+)\}`).FindString(g); left != "" {
		t.Errorf("%s was not filled in", left)
	}
}

func TestTheKeyHasOneNameInEveryEnvironment(t *testing.T) {
	for app, want := range map[string]string{"Notes": "NOTES_KEY", "Shop-list 2": "SHOP_LIST_2_KEY"} {
		if got := keyEnv(app); got != want {
			t.Errorf("%s: got %s, want %s", app, got, want)
		}
	}
}

func TestAnOlderKeyThatIsNoneOfTheFourOpensNothingHere(t *testing.T) {
	w := open(t, func(c *Config) { c.Older = &limited{} })
	mux := http.NewServeMux()
	w.Handle(mux)
	for _, path := range []string{"/v1/projects", "/v1/connect", "/v1/keys", "/v1/agents"} {
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Authorization", "Bearer old")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, r)
		if rec.Code != 403 {
			t.Errorf("GET %s: %d", path, rec.Code)
		}
	}
}

type limited struct{ olderKeys }

func (limited) Who(string) (Key, error) { return Key{ID: "old", Holder: "bot", Older: true}, nil }

// forgetful gives up older keys without saying that they are.
type forgetful struct{ olderKeys }

func (forgetful) Who(string) (Key, error) {
	return Key{ID: "old", Access: Owner, Holder: "Phone"}, nil
}

func TestAnOlderKeyThatIsNotSaidToBeOneOpensNothing(t *testing.T) {
	w := open(t, func(c *Config) { c.Older = &forgetful{olderKeys{owners: 1}} })
	w.must(add(w, "shop", "Shop"))
	_, err := w.Who("old")
	w.is(err, ErrNoKey)
	mux := http.NewServeMux()
	w.Handle(mux)
	for _, call := range []string{"GET /v1/me", "GET /v1/keys", "DELETE /v1/keys/old", "GET /v1/agents", "DELETE /v1/projects/shop"} {
		method, path, _ := strings.Cut(call, " ")
		r := httptest.NewRequest(method, path, nil)
		r.Header.Set("Authorization", "Bearer old")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, r)
		if rec.Code != 401 || !strings.Contains(rec.Body.String(), ErrNoKey.Error()) {
			t.Errorf("%s: %d %s", call, rec.Code, rec.Body)
		}
	}
	if projects, err := w.Projects(); err != nil || len(projects) != 1 {
		t.Errorf("projects %+v, %v", projects, err)
	}

	// An app that takes it in by a way of its own gets nothing out with it either.
	k := Key{ID: "old", Access: Owner, Holder: "Phone"}
	_, err = w.AllowReport(k, "backup", "Backup")
	w.is(err, ErrNoKey)
	k.Older = true
	_, err = w.AllowReport(k, "backup", "Backup")
	w.must(err)

	// Nor does one from an app that has no older keys.
	w = open(t, nil)
	_, err = w.AllowReport(k, "backup", "Backup")
	w.is(err, ErrNoKey)
}

// What the app does by itself has no key. Only the calls that are for that are
// taken for it, and not a key without an id that somebody handed on.
func TestAKeyWithoutAnIDGivesNothingOut(t *testing.T) {
	for what, older := range map[string]Older{"without older keys": nil, "with older keys": &olderKeys{owners: 1}} {
		t.Run(what, func(t *testing.T) {
			w := open(t, func(c *Config) { c.Older = older })
			mine, _, err := w.MakeOwnerKey("Mac", "The app")
			w.must(err)
			nobody := Key{Access: Owner, Holder: "Phone"}
			for name, call := range map[string]func() error{
				"a key for a machine":  func() error { _, err := w.AllowReport(nobody, "backup", "Backup"); return err },
				"an owner key":         func() error { _, _, err := w.makeOwnerKey(nobody, "Phone"); return err },
				"another in its place": func() error { _, _, err := w.replaceKey(nobody, mine.ID); return err },
				"the key of all":       func() error { _, _, err := w.agentKey(nobody, Read); return err },
				"a new one of those":   func() error { _, _, err := w.newAgentKey(nobody, Write, true); return err },
			} {
				if err := call(); !errors.Is(err, ErrNoKey) {
					t.Errorf("%s was given out: %v", name, err)
				}
			}
			// The app itself goes on as before.
			_, _, err = w.AgentKey(Read, "The app")
			w.must(err)
			_, _, err = w.NewAgentKey(Read, true, "The app")
			w.must(err)
			_, _, err = w.ReplaceKey(mine.ID, "The app")
			w.must(err)
		})
	}
}

// olderKeys are an app's keys from before.
type olderKeys struct{ owners int }

func (o *olderKeys) Who(raw string) (Key, error) {
	if raw == "old" {
		return Key{ID: "old", Access: Owner, Holder: "Phone", Older: true}, nil
	}
	return Key{}, ErrNoKey
}
func (o *olderKeys) List() ([]Key, error)        { return []Key{{ID: "old", Access: Owner, Older: true}}, nil }
func (o *olderKeys) Owners(Querier) (int, error) { return o.owners, nil }
func (o *olderKeys) Works(_ Querier, k Key) error {
	if k.ID != "old" || o.owners < 1 {
		return ErrNoKey
	}
	return nil
}
func (o *olderKeys) Stop(_ *sql.Tx, id string) error {
	if id != "old" {
		return ErrNotFound
	}
	o.owners--
	return nil
}

func TestOlderKeysWorkAndCountAsOwners(t *testing.T) {
	o := &olderKeys{owners: 1}
	w := open(t, func(c *Config) { c.Older = o })
	k, err := w.Who("old")
	w.must(err)
	if !k.Older || k.Access != Owner {
		t.Errorf("old key is %+v", k)
	}
	mine, _, err := w.MakeOwnerKey("Mac", "x")
	w.must(err)
	if keys, err := w.Keys(); err != nil || len(keys) != 2 || !keys[1].Older {
		t.Errorf("keys %+v, %v", keys, err)
	}
	w.must(w.RemoveKey("old"))
	w.is(w.RemoveKey(mine.ID), ErrLastOwner)
	o.owners = 1
	w.must(w.RemoveKey(mine.ID))
	w.is(w.RemoveKey("nobody"), ErrNotFound)
}

func TestAReportKeyGoesWithItsSubject(t *testing.T) {
	w := open(t, nil)
	_, err := w.AddProject("shop", "Shop")
	w.must(err)
	writer := w.writer("shop")
	_, err = w.AllowReport(Key{Access: Read, Project: "shop"}, "backup", "Backup")
	w.is(err, ErrNotAllowed)

	one, err := w.AllowReport(writer, "backup", "Backup")
	w.must(err)
	two, err := w.AllowReport(writer, "backup", "Backup")
	w.must(err)
	other, err := w.AllowReport(writer, "mail", "Mail")
	w.must(err)
	k, raw, err := w.Collect(one)
	w.must(err)
	if k.Access != Report || k.Subject != "backup" || k.Sees() || k.Changes() {
		t.Errorf("collected %+v", k)
	}
	w.must(w.StopReports("backup"))
	_, err = w.Key(raw)
	w.is(err, ErrNoKey)
	_, _, err = w.Collect(two)
	w.is(err, ErrNoKey)
	_, _, err = w.Collect(other)
	w.must(err)
}

func TestRemovingAProjectTakesItsRequestsToo(t *testing.T) {
	var gone []string
	var w *world
	w = open(t, func(c *Config) {
		c.Removed = func(id string) error {
			gone = append(gone, id)
			return w.StopReports("backup")
		}
	})
	_, err := w.AddProject("shop", "Shop")
	w.must(err)
	secret, err := w.AllowReport(w.writer("shop"), "backup", "Backup")
	w.must(err)
	_, raw, err := w.oldKey(Read, "shop", "Claude", "x")
	w.must(err)
	w.must(w.RemoveProject("shop"))
	_, err = w.Key(raw)
	w.is(err, ErrNoKey)
	_, _, err = w.Collect(secret)
	w.is(err, ErrNoKey)
	if len(gone) != 1 || gone[0] != "shop" {
		t.Errorf("the app was told of %v", gone)
	}
	w.is(w.RemoveProject("shop"), ErrNotFound)
}

// Clocks are put back, by hand or by a server that starts without the time.
func TestWhatIsEndedStaysEndedWhateverTheClockSays(t *testing.T) {
	for how, end := range map[string]func(*world) error{
		"replaced": func(w *world) error { return w.Adopt(Project{ID: "shop", Name: "Another shop", AddedAt: w.now}) },
		"removed":  func(w *world) error { return w.RemoveProject("shop") },
		"removed, and there is another": func(w *world) error {
			return errors.Join(w.RemoveProject("shop"), add(w, "shop", "Another shop"))
		},
	} {
		t.Run(how, func(t *testing.T) {
			w := open(t, nil)
			before := w.now
			w.now = w.now.Add(48 * time.Hour)
			w.must(add(w, "shop", "Shop"))
			w.now = w.now.Add(time.Minute)
			_, raw, err := w.oldKey(Write, "shop", "Claude", "Owner")
			w.must(err)
			made := w.now

			w.now = w.now.Add(time.Minute)
			w.must(end(w))
			for _, now := range []time.Time{w.now, made, made.Add(-time.Second), before} {
				w.now = now
				_, err := w.Who(raw)
				w.is(err, ErrNoKey)
				if keys, err := w.Keys(); err != nil || len(keys) != 0 {
					t.Errorf("at %s: the keys are %+v, %v", now, keys, err)
				}
			}
		})
	}
}

// Whatever address leads to a server, and however often it starts, it is the same.
func TestAServerKeepsItsID(t *testing.T) {
	name := filepath.Join(t.TempDir(), "app.db")
	id := openAt(t, name, 1, nil).ServerID()
	if again := openAt(t, name, 1, nil).ServerID(); !regexp.MustCompile(`^server_[0-9a-f]{24}$`).MatchString(id) || again != id {
		t.Errorf("it is %q, and after a start %q", id, again)
	}
	if other := open(t, nil).ServerID(); other == id {
		t.Errorf("two servers are both %q", id)
	}
}

func add(w *world, id, name string) error {
	_, err := w.AddProject(id, name)
	return err
}

// The app may take a while to let go of a project's things. Nobody gets
// anything for it in the meantime, and others go on as always.
func TestNothingIsGivenForAProjectThatIsBeingRemoved(t *testing.T) {
	const why = "being removed"
	var w *world
	var during func()
	w = open(t, func(c *Config) { c.Removed = func(string) error { during(); return nil } })
	mux := http.NewServeMux()
	w.Handle(mux)
	owner, ownerKey, err := w.MakeOwnerKey("Mira's Mac", "x")
	w.must(err)
	w.must(add(w, "shop", "Shop"))
	w.must(add(w, "mail", "Mail"))
	projects, err := w.Projects()
	w.must(err)
	here := projects[1]
	old, _, err := w.oldKey(Write, "shop", "Claude", "x")
	w.must(err)
	shared, raw, err := w.AgentKey(Write, "x")
	w.must(err)
	agent, err := w.register(shared, `["shop","mail"]`)
	w.must(err)

	held := 0
	during = func() {
		if held++; held > 1 {
			return // "removing it once more" got through
		}
		for what, give := range map[string]func() error{
			"registering":           func() error { _, err := w.register(shared, `["mail","shop"]`); return err },
			"by its name":           func() error { _, err := w.register(shared, `[{"name":"SHOP"}]`); return err },
			"adding":                func() error { return add(w, "shop", "Another shop") },
			"adopting another":      func() error { return w.Adopt(Project{ID: "shop", Name: "Another shop", AddedAt: w.now.Add(1)}) },
			"a key that reports":    func() error { _, err := w.AllowReport(old, "backup", "Backup"); return err },
			"one, for an agent":     func() error { _, err := w.AllowReport(agent, "backup", "Backup"); return err },
			"removing it once more": func() error { return w.RemoveProject("shop") },
		} {
			if err := give(); err == nil || !strings.Contains(err.Error(), why) {
				t.Errorf("%s: %v", what, err)
			}
		}
		w.must(w.Adopt(here)) // as at every start: it is here, and goes on being removed
		if projects, err := w.Projects(); err != nil || len(projects) != 2 || projects[0].Removing || !projects[1].Removing {
			t.Errorf("projects %+v, %v", projects, err)
		}
		if me, err := w.Me(shared); err != nil || strings.Contains(fmt.Sprint(me["known_apps"]), "shop") {
			t.Errorf("an agent is shown %v, %v", me["known_apps"], err)
		}
		if k, err := w.calls(raw, AgentHeader, agent.Agent); err != nil || !slices.Equal(k.Apps, []string{"mail"}) {
			t.Errorf("an agent that was registered for it is %+v, %v", k, err)
		}
		_, _, err := w.ReplaceKey(old.ID, "Owner")
		w.is(err, ErrNotFound)
		if code, said := w.post(mux, "/v1/projects", `{"id":"shop","name":"Another shop"}`, "Authorization", "Bearer "+ownerKey); code != 409 || !strings.Contains(said, why) {
			t.Errorf("POST /v1/projects: %d %s", code, said)
		}
		if keys, err := w.Keys(); err != nil || len(keys) != 2 || !slices.ContainsFunc(keys, func(k Key) bool { return k.ID == owner.ID }) || !slices.ContainsFunc(keys, func(k Key) bool { return k.ID == shared.ID }) {
			t.Errorf("the keys are %+v, %v", keys, err)
		}
		_, err = w.register(shared, `["mail"]`)
		w.must(err)
	}
	w.must(w.RemoveProject("shop"))
	if held != 1 {
		t.Fatalf("the app was told %d times", held)
	}
	projects, err = w.Projects()
	w.must(err)
	if len(projects) != 1 || projects[0].ID != "mail" {
		t.Errorf("projects %+v", projects)
	}
	// Then the id is free.
	w.must(add(w, "shop", "Another shop"))
	_, err = w.register(shared, `["shop"]`)
	w.must(err)
}

// The app may fail to let go, or break off. The project is then as it was, but
// for its keys, and the owner can try again.
func TestAProjectThatCouldNotBeRemovedCanBeRemovedAgain(t *testing.T) {
	full := errors.New("the disk is full")
	for what, fail := range map[string]func() error{"an error": func() error { return full }, "a panic": func() error { panic(full) }} {
		t.Run(what, func(t *testing.T) {
			try := fail
			w := open(t, func(c *Config) { c.Removed = func(string) error { return try() } })
			w.must(add(w, "shop", "Shop"))
			_, before, err := w.oldKey(Write, "shop", "Claude", "x")
			w.must(err)
			func() {
				defer func() { _ = recover() }()
				w.is(w.RemoveProject("shop"), full)
			}()
			if projects, err := w.Projects(); err != nil || len(projects) != 1 || projects[0].Removing {
				t.Errorf("projects %+v, %v", projects, err)
			}
			if keys, err := w.Keys(); err != nil || len(keys) != 0 {
				t.Errorf("keys %+v, %v", keys, err)
			}

			// The owner may keep it after all, and remove it later.
			_, after, err := w.oldKey(Write, "shop", "Claude", "x")
			w.must(err)
			try = func() error { return nil }
			w.must(w.RemoveProject("shop"))
			for _, raw := range []string{before, after} {
				_, err := w.Key(raw)
				w.is(err, ErrNoKey)
			}
			w.is(w.RemoveProject("shop"), ErrNotFound)
		})
	}
}

// What is on the disk while the app lets go is what a server that dies there
// finds when it starts again. Nobody is to begin anything in what is half gone, so
// the project stays closed until the owner has finished it.
func TestAServerThatDiesWhileItRemovesAProject(t *testing.T) {
	left := filepath.Join(t.TempDir(), "left.db")
	var w *world
	w = open(t, func(c *Config) {
		c.Removed = func(string) error { _, err := w.db.Exec(`VACUUM INTO ?`, left); return err }
	})
	w.must(add(w, "shop", "Shop"))
	projects, err := w.Projects()
	w.must(err)
	here := projects[0]
	_, raw, err := w.oldKey(Write, "shop", "Claude", "x")
	w.must(err)
	w.must(w.RemoveProject("shop"))

	told := 0
	again := func(c *Config) { c.Removed = func(string) error { told++; return nil } }
	for range 2 { // however often it starts
		w = openAt(t, left, 1, again)
		w.must(w.Adopt(here)) // the app still has it, and starts as always
		w.now = w.now.Add(aliveFor)
		shared, _, err := w.AgentKey(Write, "x")
		w.must(err)
		_, err = w.register(shared, `["shop"]`)
		w.is(err, ErrRemoving)
		_, err = w.register(shared, `[{"name":"Shop"}]`)
		w.is(err, ErrRemoving)
		w.is(add(w, "shop", "Shop"), ErrRemoving)
		_, err = w.db.Exec(`DELETE FROM access_keys WHERE project = ?`, everybody)
		w.must(err)
	}
	w = openAt(t, left, 1, again)
	if projects, err := w.Projects(); err != nil || len(projects) != 1 || projects[0].ID != "shop" || !projects[0].Removing {
		t.Errorf("projects %+v, %v", projects, err)
	}
	if keys, err := w.Keys(); err != nil || len(keys) != 0 {
		t.Errorf("keys %+v, %v", keys, err)
	}
	_, err = w.Key(raw)
	w.is(err, ErrNoKey)
	// Whoever was removing it may still be at it, until nothing was heard for a while.
	w.is(w.RemoveProject("shop"), ErrRemoving)
	w.now = w.now.Add(aliveFor)
	w.must(w.RemoveProject("shop"))
	if projects, err := w.Projects(); err != nil || len(projects) != 0 || told != 1 {
		t.Errorf("projects %+v, %v, and the app was told %d times", projects, err, told)
	}
	w.must(add(w, "shop", "Another shop"))
}

// An app's command line has the same database as its server.
func TestAProjectThatIsBeingRemovedIsKnownToEveryProgram(t *testing.T) {
	for what, d := range databases {
		if d.connections == 1 {
			continue
		}
		t.Run(what, func(t *testing.T) {
			var at atomic.Int64
			var w, beside *world
			name := "file:" + filepath.Join(t.TempDir(), "app.db") + d.options
			program := func(removed func(string) error) *world {
				return openAt(t, name, d.connections, func(c *Config) {
					c.KeyFile = filepath.Join(t.TempDir(), "keys")
					c.Now = func() time.Time { return time.Unix(at.Load(), 0) }
					c.Removed = removed
				})
			}
			told := 0
			w = program(func(string) error {
				told++
				projects, err := beside.Projects()
				w.must(err)
				shared, _, err := beside.AgentKey(Write, "x")
				w.must(err)
				_, err = beside.register(shared, `["shop"]`)
				w.is(err, ErrRemoving)
				w.is(add(beside, "shop", "Shop"), ErrRemoving)
				w.is(beside.RemoveProject("shop"), ErrRemoving)
				w.must(beside.Adopt(projects[0]))

				// It takes long, and says that it is still at it.
				at.Add(int64(aliveFor/time.Second) * 10)
				said := func() (at string) {
					w.must(w.db.QueryRow(`SELECT alive_at FROM access_removals`).Scan(&at))
					return at
				}
				for end := time.Now().Add(10 * time.Second); said() != stamp(w.cfg.Now()); time.Sleep(time.Millisecond) {
					if time.Now().After(end) {
						t.Fatal("it doesn't say that it is still there")
					}
				}
				w.is(beside.RemoveProject("shop"), ErrRemoving)
				return nil
			})
			w.beat = time.Millisecond
			beside = program(func(string) error { t.Error("the other program removed it as well"); return nil })
			w.must(add(w, "shop", "Shop"))
			w.must(w.RemoveProject("shop"))
			if told != 1 {
				t.Errorf("the app was told %d times", told)
			}
			w.is(beside.RemoveProject("shop"), ErrNotFound)
			w.must(add(beside, "shop", "Another shop"))
		})
	}
}

// One that was away for long, such as a machine that slept, finds that another
// program went on with it. It must not take away what came after.
func TestARemovalThatAnotherProgramFinished(t *testing.T) {
	var w *world
	calls := 0
	w = open(t, func(c *Config) {
		c.Removed = func(string) error {
			if calls++; calls == 1 {
				w.now = w.now.Add(aliveFor)
				w.must(w.RemoveProject("shop"))
				w.must(add(w, "shop", "Another shop"))
			}
			return nil
		}
	})
	w.must(add(w, "shop", "Shop"))
	w.is(w.RemoveProject("shop"), ErrRemoving)
	if projects, err := w.Projects(); err != nil || len(projects) != 1 || projects[0].Name != "Another shop" || projects[0].Removing {
		t.Errorf("projects %+v, %v", projects, err)
	}
}

// The database goes back and forth between this version and those before it, which
// don't know that a project is on its way out.
func TestAnOlderVersionMayHaveBeenThereDuringARemoval(t *testing.T) {
	name := filepath.Join(t.TempDir(), "app.db")
	w := openAt(t, name, 1, nil)
	w.must(add(w, "shop", "Shop"))
	_, err := w.db.Exec(`DROP TABLE access_removals`) // from before there was one
	w.must(err)
	w = openAt(t, name, 1, nil)
	half := func() {
		t.Helper()
		_, err := w.db.Exec(`INSERT OR REPLACE INTO access_removals SELECT id, added_at, 'x', ? FROM access_projects WHERE id = 'shop'`, stamp(w.now))
		w.must(err)
		if p, err := FindProject(w.db, "shop"); err != nil || !p.Removing {
			t.Fatalf("it is %+v, %v", p, err)
		}
	}
	shared, raw, err := w.AgentKey(Write, "x")
	w.must(err)

	// It registers somebody for it, which doesn't count here.
	half()
	w.must(add(w, "mail", "Mail"))
	agent, err := w.register(shared, `["mail"]`)
	w.must(err)
	_, err = w.db.Exec(`INSERT INTO access_agent_apps VALUES (?, 'shop')`, agent.Agent)
	w.must(err)
	if k, err := w.calls(raw, AgentHeader, agent.Agent); err != nil || k.MayChange("shop") || !k.MayChange("mail") {
		t.Errorf("the agent is %+v, %v", k, err)
	}

	// It finishes the removal, and puts another in its place. That one is open.
	_, err = w.db.Exec(`UPDATE access_projects SET name = 'Another shop', added_at = ? WHERE id = 'shop'`, stamp(w.now.Add(time.Hour)))
	w.must(err)
	_, err = w.register(shared, `["shop"]`)
	w.must(err)

	// Another that the app has by now comes in at the start, once nobody is removing the first.
	half()
	another := Project{ID: "shop", Name: "A third shop", AddedAt: w.now.Add(2 * time.Hour)}
	w.is(w.Adopt(another), ErrRemoving)
	w.now = w.now.Add(aliveFor)
	w.must(w.Adopt(another))
	if p, err := FindProject(w.db, "shop"); err != nil || p.Name != "A third shop" || p.Removing {
		t.Errorf("it is %+v, %v", p, err)
	}
}

// How an app may have set up its database: what a transaction locks, and when,
// differs in each.
var databases = map[string]struct {
	options     string
	connections int
}{
	"one connection":                  {"", 1},
	"one that logs ahead":             {"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)", 8},
	"one that locks at the start too": {"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_txlock=immediate", 8},
	"one with a rollback journal":     {"?_pragma=busy_timeout(5000)&_pragma=journal_mode(DELETE)", 8},
}

// An agent may be half registered when the project's removal begins. Either it
// loses it with the others, or it doesn't get it.
func TestAnAgentThatIsHalfRegisteredDoesNotSlipThrough(t *testing.T) {
	for what, d := range databases {
		t.Run(what, func(t *testing.T) {
			at := time.Date(2026, 3, 4, 9, 41, 0, 0, time.UTC)
			var pause atomic.Pointer[func()] // the next time somebody asks what time it is
			letting, finish := make(chan struct{}), make(chan struct{})
			w := openAt(t, "file:"+filepath.Join(t.TempDir(), "app.db")+d.options, d.connections, func(c *Config) {
				c.Now = func() time.Time {
					if wait := pause.Swap(nil); wait != nil {
						(*wait)()
					}
					return at
				}
				c.Removed = func(string) error { close(letting); <-finish; return nil }
			})
			w.must(add(w, "shop", "Shop"))
			shared, raw, err := w.AgentKey(Write, "x")
			w.must(err)

			half, goOn := make(chan struct{}), make(chan struct{})
			wait := func() { close(half); <-goOn }
			pause.Store(&wait)
			type result struct {
				k   Key
				err error
			}
			made := make(chan result, 1)
			go func() {
				k, err := w.register(shared, `["shop"]`)
				made <- result{k, err}
			}()
			<-half // it has seen that the project is there, and written nothing
			removed := make(chan error, 1)
			go func() { removed <- w.RemoveProject("shop") }()
			select {
			case <-letting:
			case <-time.After(300 * time.Millisecond): // it waits for the agent, as it should
			}
			close(goOn)
			agent := <-made
			select {
			case <-letting:
			case err := <-removed:
				t.Fatalf("the project was not removed: %v", err)
			}
			if k, err := w.calls(raw, AgentHeader, agent.k.Agent); err != nil || !k.Unregistered() {
				t.Errorf("while the app lets go: %+v, %v", k, err)
			}
			close(finish)
			w.must(<-removed)
			t.Logf("the agent that was half registered: %v", agent.err)
		})
	}
}

// Many register all the while a project is removed.
func TestNobodyRegistersBetweenTheCheckAndTheSweep(t *testing.T) {
	for what, d := range databases {
		t.Run(what, func(t *testing.T) {
			var once sync.Once
			letting, finish := make(chan struct{}), make(chan struct{})
			w := openAt(t, "file:"+filepath.Join(t.TempDir(), "app.db")+d.options, d.connections, func(c *Config) {
				c.Removed = func(string) error { once.Do(func() { close(letting) }); <-finish; return nil }
			})
			w.must(add(w, "shop", "Shop"))
			shared, _, err := w.AgentKey(Write, "x")
			w.must(err)
			var (
				wg         sync.WaitGroup
				stop       atomic.Bool
				tries, got atomic.Int64
			)
			for i := range 4 {
				wg.Go(func() {
					for !stop.Load() {
						_, err := w.Register(shared, "", Registration{Apps: AppList{{ID: "shop"}}, Agent: fmt.Sprint("agent ", i), RunsIn: "Terminal"})
						tries.Add(1)
						if err == nil {
							got.Add(1)
						}
					}
				})
			}
			some := func(n int64) {
				for to := tries.Load() + n; tries.Load() < to; {
					time.Sleep(time.Millisecond)
				}
			}
			some(20)
			removed := make(chan error, 1)
			go func() {
				for {
					// Among so many it may wait too long for its turn.
					err := w.RemoveProject("shop")
					if err == nil || !strings.Contains(err.Error(), "database is locked") {
						removed <- err
						return
					}
				}
			}()
			select {
			case <-letting:
			case err := <-removed:
				t.Fatalf("the project was not removed: %v", err)
			}
			some(20)
			nobody := func(when string) {
				for _, a := range w.agents() {
					if len(a.Apps) != 0 {
						t.Errorf("%s: %+v", when, a)
					}
				}
			}
			nobody("while the app lets go")
			close(finish)
			w.must(<-removed)
			stop.Store(true)
			wg.Wait()
			nobody("when it is gone")
			if got.Load() == 0 {
				t.Error("nobody registered at all, so this proves nothing")
			}
		})
	}
}

// An earlier version could leave a key behind when it removed a project.
func TestAKeyThatWasLeftBehindIsNotTheNextProjects(t *testing.T) {
	w := open(t, nil)
	w.must(add(w, "shop", "Shop"))
	_, left, err := w.oldKey(Write, "shop", "Claude", "Owner")
	w.must(err)
	_, err = w.db.Exec(`DELETE FROM access_projects`)
	w.must(err)
	w.must(add(w, "shop", "Another shop"))
	_, err = w.Key(left)
	w.is(err, ErrNoKey)
}

func (w *world) post(h http.Handler, path, body string, headers ...string) (int, string) {
	r := httptest.NewRequest("POST", path, strings.NewReader(body))
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return rec.Code, rec.Body.String()
}

// Browsers say where a page came from. Programs don't, and are let through.
func TestGuard(t *testing.T) {
	w := open(t, nil)
	h := Guard(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}), "https://notes.example")
	for _, c := range []struct {
		what    string
		want    int
		headers []string
	}{
		{"a program", 200, nil},
		{"the app's own page", 200, []string{"Origin", "http://example.com", "Sec-Fetch-Site", "same-origin"}},
		{"its public address", 200, []string{"Origin", "https://notes.example", "Sec-Fetch-Site", "cross-site"}},
		{"a proxy that says what it was asked for", 200, []string{"Origin", "https://phone.example", "X-Forwarded-Host", "phone.example"}},
		{"another page", 403, []string{"Origin", "https://elsewhere.example"}},
		{"another page behind the proxy", 403, []string{"Origin", "https://elsewhere.example", "X-Forwarded-Host", "phone.example"}},
		{"a page with no origin", 403, []string{"Origin", "null", "Sec-Fetch-Site", "cross-site"}},
	} {
		if code, _ := w.post(h, "/mcp", "", c.headers...); code != c.want {
			t.Errorf("%s: %d, want %d", c.what, code, c.want)
		}
	}
}

// The address an owner copies has to work on other machines.
func TestAddress(t *testing.T) {
	w := open(t, nil)
	h := http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) { _, _ = rw.Write([]byte(w.Address(r))) })
	serve := func(listen string) string {
		l, err := net.Listen("tcp4", listen)
		w.must(err)
		srv := &httptest.Server{Listener: l, Config: &http.Server{Handler: h}}
		srv.Start()
		t.Cleanup(srv.Close)
		_, port, err := net.SplitHostPort(l.Addr().String())
		w.must(err)
		return port
	}
	get := func(port, host string, headers ...string) string {
		r, err := http.NewRequest("GET", "http://127.0.0.1:"+port, nil)
		w.must(err)
		r.Host = host
		for i := 0; i+1 < len(headers); i += 2 {
			r.Header.Set(headers[i], headers[i+1])
		}
		resp, err := http.DefaultClient.Do(r)
		w.must(err)
		defer func() { _ = resp.Body.Close() }()
		b := make([]byte, 200)
		n, _ := resp.Body.Read(b)
		return string(b[:n])
	}
	all, here := serve("0.0.0.0:0"), serve("127.0.0.1:0")
	if got := get(here, "localhost:"+here); got != "http://localhost:"+here {
		t.Errorf("a server on this machine only: %s", got)
	}
	if got := get(all, "notes.lan:1234"); got != "http://notes.lan:1234" {
		t.Errorf("reached by a name: %s", got)
	}
	host := networkAddress()
	if host == "" {
		t.Skip("this machine has no network")
	}
	want := "http://" + net.JoinHostPort(host, all)
	if got := get(all, "127.0.0.1:"+all); got != want {
		t.Errorf("reached from this machine: %s, want %s", got, want)
	}
	if got := get(all, "notes.example", "X-Forwarded-For", "203.0.113.9", "X-Forwarded-Proto", "https"); got != want {
		t.Errorf("reached through a proxy: %s, want %s", got, want)
	}
}

func TestAReportKeyIsCollectedOnceInTenMinutes(t *testing.T) {
	w := open(t, nil)
	after := func(wait time.Duration) (string, error) {
		secret, err := w.AllowReport(w.writer("shop"), "backup", "Backup")
		w.must(err)
		w.now = w.now.Add(wait)
		_, raw, err := w.Collect(secret)
		w.now = w.now.Add(pollEvery)
		if err == nil {
			_, _, again := w.Collect(secret)
			w.is(again, ErrExpired)
		}
		return raw, err
	}
	raw, err := after(reportLife - time.Second)
	w.must(err)
	if k, err := w.Who(raw); err != nil || k.MadeBy != "Claude" || k.Subject != "backup" {
		t.Errorf("collected %+v, %v", k, err)
	}
	_, err = after(reportLife)
	w.is(err, ErrExpired)
}

// What an agent asked for before nobody asked is over, answered or not.
func TestNobodyCollectsAnyOtherKey(t *testing.T) {
	w := open(t, nil)
	w.must(add(w, "shop", "Shop"))
	for _, state := range []string{"waiting", "allowed"} {
		_, err := w.db.Exec(`INSERT INTO access_requests VALUES (?, ?, 'amber-cedar-41', 'write', 'shop', 'Shop', 'x', '', '', '', '', 0, ?, '', ?, ?)`,
			state, digest(state), state, stamp(w.now), stamp(w.now.Add(time.Hour)))
		w.must(err)
		_, _, err = w.Collect(state)
		w.is(err, ErrNoKey)
	}
	mux := http.NewServeMux()
	w.Handle(mux)
	if code, said := w.post(mux, "/v1/connect", `{"project":"shop","access":"write","holder":"x"}`); code != 410 || !strings.Contains(said, "/llms.txt") {
		t.Errorf("asking: %d %s", code, said)
	}
	_, owner, err := w.MakeOwnerKey("Mira's Mac", "x")
	w.must(err)
	r := httptest.NewRequest("GET", "/v1/requests", nil) // an app from before looks every few seconds
	r.Header.Set("Authorization", "Bearer "+owner)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, r)
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != "[]" {
		t.Errorf("who asks: %d %s", rec.Code, rec.Body)
	}
}

// collects has a machine at an address collect a key, through a proxy or not.
func (w *world) collects(h http.Handler, addr, says, secret string, headers ...string) int {
	r := httptest.NewRequest("POST", "/v1/connect/key", strings.NewReader(`{"request":"`+secret+`"}`))
	r.RemoteAddr = net.JoinHostPort(addr, "4000")
	if says != "" {
		r.Header.Set("X-Forwarded-For", says)
	}
	for i := 0; i+1 < len(headers); i += 2 {
		if headers[i] == "Host" {
			r.Host = headers[i+1]
		} else {
			r.Header.Set(headers[i], headers[i+1])
		}
	}
	rec := httptest.NewRecorder()
	Guard(h).ServeHTTP(rec, r)
	return rec.Code
}

func (w *world) reports() string {
	secret, err := w.AllowReport(w.writer("shop"), "backup", "Backup")
	w.must(err)
	return secret
}

func TestGuessingIsSlowedDownForWhoeverGuesses(t *testing.T) {
	for what, x := range map[string]struct {
		guesses, other [2]string // the address, and who the proxy says it is for
		proxied        bool
	}{
		"beside a neighbour":                {[2]string{"192.0.2.7", ""}, [2]string{"192.0.2.8", ""}, false},
		"in one IPv6 network":               {[2]string{"2001:db8:1:2::1", ""}, [2]string{"2001:db8:1:2::2", ""}, false},
		"behind a proxy":                    {[2]string{"127.0.0.1", "198.51.100.1, 203.0.113.9"}, [2]string{"127.0.0.1", "203.0.113.10"}, true},
		"past the proxy, in another's name": {[2]string{"192.0.2.7", "203.0.113.10"}, [2]string{"127.0.0.1", "203.0.113.10"}, true},
	} {
		w := open(t, func(c *Config) { c.ThroughProxy = x.proxied })
		mux := http.NewServeMux()
		w.Handle(mux)
		for i := range triesAllowed {
			if code := w.collects(mux, x.guesses[0], x.guesses[1], fmt.Sprint("guess", i)); code != 400 {
				t.Errorf("%s: guess %d: %d", what, i, code)
			}
		}
		if code := w.collects(mux, x.guesses[0], x.guesses[1], w.reports()); code != 429 {
			t.Errorf("%s: one more: %d", what, code)
		}
		if code := w.collects(mux, x.other[0], x.other[1], w.reports()); code != 200 {
			t.Errorf("%s: another machine: %d", what, code)
		}
		w.now = w.now.Add(triesWindow)
		if code := w.collects(mux, x.guesses[0], x.guesses[1], w.reports()); code != 200 {
			t.Errorf("%s: five minutes later: %d", what, code)
		}
	}
}

// A site can point its own name at the server, and then its page looks like the
// server's own. Programs are let in by any name.
func TestOnlyAProgramThatReachesTheServerCollectsAKey(t *testing.T) {
	w := open(t, nil)
	mux := http.NewServeMux()
	w.Handle(mux)
	const elsewhere = "elsewhere.example"
	for what, headers := range map[string][]string{
		"a page":                   {"Host", elsewhere, "Origin", "http://" + elsewhere, "Sec-Fetch-Site", "same-origin"},
		"one in an older browser":  {"Host", elsewhere, "Origin", "http://" + elsewhere},
		"one with no origin":       {"Host", elsewhere, "Sec-Fetch-Site", "same-origin"},
		"a program behind a proxy": {"X-Forwarded-For", "203.0.113.9"},
	} {
		if code := w.collects(mux, "192.0.2.7", "", w.reports(), headers...); code != 403 {
			t.Errorf("%s: %d", what, code)
		}
	}
	for _, host := range []string{"192.0.2.10:8090", "tower.local:8090", "tower:8090", "notes.home.arpa"} {
		if code := w.collects(mux, "192.0.2.7", "", w.reports(), "Host", host); code != 200 {
			t.Errorf("a program at %s: %d", host, code)
		}
	}
	w = open(t, func(c *Config) { c.ThroughProxy = true })
	mux = http.NewServeMux()
	w.Handle(mux)
	if code := w.collects(mux, "192.0.2.7", "203.0.113.9", w.reports()); code != 200 {
		t.Errorf("through a proxy that is allowed: %d", code)
	}
}

// A call can be under way when the owner's key it came in with is stopped.
func TestAnOwnerKeyThatWasStoppedGivesNothingOut(t *testing.T) {
	calls := map[string]func(w *world, by, old, shared Key) error{
		"make an owner key":    func(w *world, by, _, _ Key) error { _, _, err := w.makeOwnerKey(by, "x"); return err },
		"copy the agents' key": func(w *world, by, _, _ Key) error { _, _, err := w.agentKey(by, Read); return err },
		"make the first one":   func(w *world, by, _, _ Key) error { _, _, err := w.agentKey(by, Write); return err },
		"make a new one":       func(w *world, by, _, _ Key) error { _, _, err := w.newAgentKey(by, Read, true); return err },
		"replace a key":        func(w *world, by, old, _ Key) error { _, _, err := w.replaceKey(by, old.ID); return err },
		"ask for a report key": func(w *world, by, _, _ Key) error { _, err := w.AllowReport(by, "backup", "Backup"); return err },
	}
	for what, call := range calls {
		for _, older := range []bool{false, true} { // from before the kit, so that only the app can look it up
			t.Run(fmt.Sprintf("%s, older=%t", what, older), func(t *testing.T) {
				o := &olderKeys{owners: 1}
				w := open(t, func(c *Config) { c.Older = o })
				w.must(add(w, "shop", "Shop"))
				old, _, err := w.oldKey(Read, "shop", "Claude", "x")
				w.must(err)
				shared, _, err := w.AgentKey(Read, "x")
				w.must(err)
				by, _, err := w.MakeOwnerKey("Lost phone", "x")
				w.must(err)
				stop := func() { w.must(w.RemoveKey(by.ID)) }
				if older {
					by, err = w.Who("old")
					w.must(err)
					stop = func() { o.owners = 0 }
				}
				w.must(call(w, by, old, shared))
				if what == "replace a key" {
					old, _, err = w.oldKey(Read, "shop", "Claude", "x")
					w.must(err)
				}
				keys, err := w.Keys()
				w.must(err)
				stop()
				w.is(call(w, by, old, shared), ErrNoKey)
				left := len(keys)
				if !older {
					left--
				}
				if now, err := w.Keys(); err != nil || len(now) != left {
					t.Errorf("there were %d keys, and there are %+v, %v", len(keys), now, err)
				}
			})
		}
	}
}
