package accesscheck_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	_ "modernc.org/sqlite"

	"github.com/wolfyy970/companion-kit/go/access"
	"github.com/wolfyy970/companion-kit/go/accesscheck"
	"github.com/wolfyy970/companion-kit/go/mcpserve"
)

// notes is a small app that keeps to the contract, unless it is given a fault.
type notes struct {
	access *access.Store
	fault  string
	log    bytes.Buffer
	dir    string

	mu    sync.Mutex
	notes map[string]note
	seen  map[string]access.Key // for the fault that remembers keys
	given map[string][]byte     // for the fault that gives a key out twice
}

type note struct{ ID, Name, Project string }

var profile = accesscheck.Profile{
	App: "Notes", Prefix: "nt",
	Read:   accesscheck.Call{Tool: "notes_list"},
	Make:   accesscheck.Call{Tool: "notes_set", Args: map[string]any{"id": "{id}", "name": "{name}"}},
	Remove: accesscheck.Call{Tool: "notes_remove", Args: map[string]any{"id": "{id}"}},
	Report: &struct {
		Path string         `json:"path"`
		Body map[string]any `json:"body"`
	}{"/v1/reports", map[string]any{"id": "{id}"}},
}

func (n *notes) is(fault string) bool { return n.fault == fault }

func (n *notes) tools() []mcpserve.Tool[access.Key] {
	object := map[string]any{"type": "object"}
	own := func(k access.Key, id string) error {
		old, there := n.notes[id]
		if there && old.Project != k.Project && !n.is("a project changes another's things") {
			return errors.New("that belongs to another project")
		}
		return nil
	}
	return []mcpserve.Tool[access.Key]{
		{Name: "notes_list", ReadOnly: true, Input: object, Run: func(context.Context, access.Key, json.RawMessage) (any, error) {
			n.mu.Lock()
			defer n.mu.Unlock()
			out := []note{}
			for _, x := range n.notes {
				out = append(out, x)
			}
			return map[string]any{"notes": out}, nil
		}},
		{Name: "notes_set", ReadOnly: n.is("a tool that writes says it only reads"), Input: object, Run: func(_ context.Context, k access.Key, args json.RawMessage) (any, error) {
			var a note
			if err := json.Unmarshal(args, &a); err != nil || a.ID == "" {
				return nil, errors.New("id is needed")
			}
			n.mu.Lock()
			defer n.mu.Unlock()
			if err := own(k, a.ID); err != nil {
				return nil, err
			}
			n.notes[a.ID] = note{a.ID, a.Name, k.Project}
			request, err := n.access.AllowReport(k, a.ID, a.Name)
			if err != nil && k.Changes() {
				return nil, err
			}
			return map[string]any{"report_key_request": request}, nil
		}},
		{Name: "notes_remove", Input: object, Run: func(_ context.Context, k access.Key, args json.RawMessage) (any, error) {
			var a note
			if err := json.Unmarshal(args, &a); err != nil {
				return nil, err
			}
			n.mu.Lock()
			defer n.mu.Unlock()
			if err := own(k, a.ID); err != nil {
				return nil, err
			}
			delete(n.notes, a.ID)
			return map[string]any{"removed": a.ID}, nil
		}},
	}
}

func (n *notes) who(r *http.Request) (access.Key, error) {
	raw, ok := access.Bearer(r)
	if !ok {
		return access.Key{}, access.ErrNoKey
	}
	n.mu.Lock()
	old, known := n.seen[raw]
	n.mu.Unlock()
	if known && n.is("a stopped key still works") {
		return old, nil
	}
	k, err := n.access.Who(raw)
	if err != nil {
		return k, err
	}
	n.mu.Lock()
	n.seen[raw] = k
	n.mu.Unlock()
	if n.is("keys are printed") {
		fmt.Fprintln(&n.log, "call with", raw)
	}
	if !k.Sees() {
		return k, access.ErrNotAllowed
	}
	return k, nil
}

// manyOwners makes the server think an owner is always left.
type manyOwners struct{}

func (manyOwners) Who(string) (access.Key, error)     { return access.Key{}, access.ErrNoKey }
func (manyOwners) List() ([]access.Key, error)        { return nil, nil }
func (manyOwners) Stop(string) error                  { return access.ErrNotFound }
func (manyOwners) Owners(access.Querier) (int, error) { return 9, nil }

func start(t *testing.T, fault string) accesscheck.Target {
	t.Helper()
	dir := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(dir, "notes.db"))
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })
	n := &notes{fault: fault, dir: dir, notes: map[string]note{}, seen: map[string]access.Key{}, given: map[string][]byte{}}
	cfg := access.Config{App: "Notes", Prefix: "nt", Removed: func(project string) error {
		n.mu.Lock()
		defer n.mu.Unlock()
		for id, x := range n.notes {
			if x.Project == project {
				delete(n.notes, id)
			}
		}
		return nil
	}}
	if n.is("the last owner can be removed") {
		cfg.Older = manyOwners{}
	}
	if n.access, err = access.Open(db, cfg); err != nil {
		t.Fatal(err)
	}
	_, owner, err := n.access.MakeKey(access.Owner, "", "Test", "Test")
	if err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	n.access.Handle(mux)
	mux.Handle("/mcp", &mcpserve.Server[access.Key]{
		Name: "notes", Version: "1", Tools: n.tools(), Who: n.who,
		May: func(k access.Key, t mcpserve.Tool[access.Key]) bool {
			return t.ReadOnly || k.Access == access.Write || n.is("a read key writes") && k.Access == access.Read
		},
		Instructions: func(access.Key) string { return "" },
		Text:         func(err error) string { return err.Error() },
	})
	mux.HandleFunc("POST /v1/reports", func(w http.ResponseWriter, r *http.Request) {
		raw, _ := access.Bearer(r)
		k, err := n.access.Who(raw)
		var a note
		_ = json.NewDecoder(r.Body).Decode(&a) // an empty id is refused below
		if err != nil || k.Subject != a.ID && !n.is("a report key reports on anything") {
			w.WriteHeader(http.StatusForbidden)
		}
	})

	var h http.Handler = n.wrap(mux, owner)
	if !n.is("other web pages get in") {
		h = access.Guard(h)
	}
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	return accesscheck.Target{Base: srv.URL, OwnerKey: owner, DataDir: dir, Log: func() string {
		n.mu.Lock()
		defer n.mu.Unlock()
		return n.log.String()
	}}
}

// wrap adds the faults that sit in front of the shared calls.
func (n *notes) wrap(next http.Handler, owner string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case n.is("a key in the address works") && r.URL.Query().Get("key") != "":
			r.Header.Set("Authorization", "Bearer "+r.URL.Query().Get("key"))
		case n.is("anybody answers requests") && r.Method == "POST" && strings.HasPrefix(r.URL.Path, "/v1/requests/"):
			r.Header.Set("Authorization", "Bearer "+owner)
		case n.is("a write key makes keys") && r.Method == "POST" && r.URL.Path == "/v1/keys":
			r.Header.Set("Authorization", "Bearer "+owner)
		case n.is("callers need an Accept header") && r.URL.Path == "/mcp" && !strings.Contains(r.Header.Get("Accept"), "text/event-stream"):
			http.Error(w, "send Accept", http.StatusBadRequest)
			return
		case n.is("keys are stored") && r.URL.Path == "/mcp":
			raw, _ := access.Bearer(r)
			_ = os.WriteFile(filepath.Join(n.dir, "calls.txt"), []byte(raw), 0o600) // a fault that fails to happen fails the test
		case n.is("a key is given out twice") && r.URL.Path == "/v1/connect/key":
			body, _ := io.ReadAll(r.Body)
			n.mu.Lock()
			again, ok := n.given[string(body)]
			n.mu.Unlock()
			if ok {
				_, _ = w.Write(again)
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(body))
			rec := httptest.NewRecorder()
			next.ServeHTTP(rec, r)
			if rec.Code == http.StatusOK {
				n.mu.Lock()
				n.given[string(body)] = rec.Body.Bytes()
				n.mu.Unlock()
			}
			w.Header().Set("Content-Type", rec.Header().Get("Content-Type"))
			w.WriteHeader(rec.Code)
			_, _ = w.Write(rec.Body.Bytes())
			return
		}
		next.ServeHTTP(w, r)
	})
}

func failed(results []accesscheck.Result) (parts []string, why string) {
	for _, r := range results {
		if len(r.Failed) > 0 {
			parts = append(parts, r.Part)
			why += r.Part + "\n  - " + strings.Join(r.Failed, "\n  - ") + "\n"
		}
	}
	return parts, why
}

func TestARightServerPasses(t *testing.T) {
	results := accesscheck.Run(profile, start(t, ""))
	if parts, why := failed(results); len(parts) > 0 {
		t.Fatalf("a server that keeps to the contract failed:\n%s", why)
	}
	for _, r := range results {
		if r.Absent {
			t.Errorf("%q was not checked", r.Part)
		}
	}
}

// Every fault is one a real server could have, and each is caught where it is.
func TestWrongServersFail(t *testing.T) {
	for fault, part := range map[string]string{
		"a read key writes":                     "a read key sees everything and changes nothing",
		"a tool that writes says it only reads": "a read key sees everything and changes nothing",
		"a project changes another's things":    "a write key changes what is its own project's, and nothing else",
		"a write key makes keys":                "only the owner makes and removes keys and projects",
		"a report key reports on anything":      "a report key reports on its one thing, and nothing else",
		"a stopped key still works":             "a replaced or removed key stops at the next call",
		"a key in the address works":            "no key, or a wrong one, is refused",
		"a key is given out twice":              "a key is collected once, by whoever asked, after the owner allows it",
		"anybody answers requests":              "only an owner can allow another owner",
		"the last owner can be removed":         "the last owner key can't be removed",
		"other web pages get in":                "another web page is refused",
		"callers need an Accept header":         "a caller that sends no Accept header and no handshake is answered",
		"keys are printed":                      "no key is shown, logged or stored",
		"keys are stored":                       "no key is shown, logged or stored",
	} {
		t.Run(fault, func(t *testing.T) {
			t.Parallel() // most of it is waiting between tries to collect a key
			parts, why := failed(accesscheck.Run(profile, start(t, fault)))
			if !slices.Contains(parts, part) {
				t.Errorf("not caught by %q. What failed:\n%s", part, why)
			}
		})
	}
}

// A profile can't hide something the server has never had without saying so.
func TestWhatIsMissingHasToBeNamed(t *testing.T) {
	p := profile
	p.Without = []string{"report"}
	for _, r := range accesscheck.Run(p, start(t, "")) {
		if r.Absent != strings.Contains(r.Part, "a report key") {
			t.Errorf("%q: absent is %v", r.Part, r.Absent)
		}
	}
	p = profile
	p.Report = &struct {
		Path string         `json:"path"`
		Body map[string]any `json:"body"`
	}{"/v1/nothing-here", map[string]any{"id": "{id}"}}
	if parts, _ := failed(accesscheck.Run(p, start(t, ""))); len(parts) == 0 {
		t.Error("a server without the reporting call passed")
	}
}
