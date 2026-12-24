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
	"sync/atomic"
	"testing"
	"time"

	_ "modernc.org/sqlite"

	"github.com/wolfyy970/companion-kit/go/access"
	"github.com/wolfyy970/companion-kit/go/accesscheck"
	"github.com/wolfyy970/companion-kit/go/mcpserve"
)

// notes is a small app that keeps to the contract, unless it is given a fault.
type notes struct {
	access *access.Store
	db     *sql.DB
	fault  string
	log    bytes.Buffer
	dir    string

	later atomic.Int64 // how far the clock was moved on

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
	tools := []mcpserve.Tool[access.Key]{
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
			if n.is("a removed thing's key still reports") {
				return nil, nil
			}
			return map[string]any{"removed": a.ID}, n.access.StopReports(a.ID)
		}},
	}
	if n.is("a tool nobody mentioned removes another's things") {
		schema := map[string]any{"type": "object", "properties": map[string]any{"which": map[string]any{"type": "string"}}}
		tools = append(tools, mcpserve.Tool[access.Key]{Name: "notes_tidy", Input: schema, Run: func(_ context.Context, _ access.Key, args json.RawMessage) (any, error) {
			var a struct{ Which string }
			if err := json.Unmarshal(args, &a); err != nil {
				return nil, err
			}
			n.mu.Lock()
			defer n.mu.Unlock()
			delete(n.notes, a.Which)
			return map[string]any{}, nil
		}})
	}
	return tools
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
		return k, n.access.NotAllowed(k, access.Read)
	}
	return k, nil
}

// manyOwners makes the server think an owner is always left.
type manyOwners struct{}

func (manyOwners) Who(string) (access.Key, error)         { return access.Key{}, access.ErrNoKey }
func (manyOwners) List() ([]access.Key, error)            { return nil, nil }
func (manyOwners) Stop(string) error                      { return access.ErrNotFound }
func (manyOwners) Owners(access.Querier) (int, error)     { return 9, nil }
func (manyOwners) Works(access.Querier, access.Key) error { return access.ErrNoKey }

func start(t *testing.T, fault string) accesscheck.Target {
	t.Helper()
	dir := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(dir, "notes.db"))
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })
	n := &notes{db: db, fault: fault, dir: dir, notes: map[string]note{}, seen: map[string]access.Key{}, given: map[string][]byte{}}
	cfg := access.Config{App: "Notes", Prefix: "nt", ThroughProxy: n.is("keys are given out through a proxy"),
		Now: func() time.Time { return time.Now().Add(time.Duration(n.later.Load())) },
		Whose: func(id string) (string, error) {
			n.mu.Lock()
			defer n.mu.Unlock()
			return n.notes[id].Project, nil
		},
		Removed: func(project string) error {
			n.mu.Lock()
			defer n.mu.Unlock()
			for id, x := range n.notes {
				if x.Project == project {
					delete(n.notes, id)
					if err := n.access.StopReports(id); err != nil {
						return err
					}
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
		Says: func(k access.Key) string {
			if n.is("an agent is not told its access when it connects") {
				return "Welcome to Notes. " + n.access.Says(k)
			}
			if n.is("a refusal doesn't say why") {
				return ""
			}
			return n.access.Says(k)
		},
		Instructions: func(access.Key) string { return "Notes keeps short notes for every project." },
		Text:         func(err error) string { return err.Error() },
	})
	mux.HandleFunc("GET /llms.txt", func(w http.ResponseWriter, r *http.Request) {
		_, _ = fmt.Fprintf(w, "# Notes\n\nNotes keeps short notes for every project.\n\n%s", n.access.Guide(access.BaseURL(r)))
	})
	mux.HandleFunc("POST /v1/reports", func(w http.ResponseWriter, r *http.Request) {
		raw, _ := access.Bearer(r)
		k, err := n.access.Who(raw)
		var a note
		_ = json.NewDecoder(r.Body).Decode(&a) // an empty id is refused below
		if errors.Is(err, access.ErrNoKey) {
			w.WriteHeader(http.StatusUnauthorized)
		} else if err != nil || k.Subject != a.ID && !n.is("a report key reports on anything") {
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
	}, Wait: func(d time.Duration) {
		if !n.is("requests never run out") && !n.is("a report key waits for ever") {
			n.later.Add(int64(d))
		}
	}}
}

// shows has the owner's lists say something else.
func shows(w http.ResponseWriter, r *http.Request, next http.Handler, change func(map[string]any)) {
	rec := httptest.NewRecorder()
	next.ServeHTTP(rec, r)
	var list []map[string]any
	if json.Unmarshal(rec.Body.Bytes(), &list) == nil {
		for _, x := range list {
			change(x)
		}
	}
	w.WriteHeader(rec.Code)
	_ = json.NewEncoder(w).Encode(list) // the caller has gone if this fails
}

// wrap adds the faults that sit in front of the shared calls.
func (n *notes) wrap(next http.Handler, owner string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		keys, requests := r.Method+r.URL.Path == "GET/v1/keys", r.Method+r.URL.Path == "GET/v1/requests"
		asks := strings.HasPrefix(r.URL.Path, "/v1/connect")
		switch {
		case n.is("the server is from before keys were told") && r.Method == "GET" && (r.URL.Path == "/v1/me" || r.URL.Path == "/v1/connect"):
			rec := httptest.NewRecorder()
			next.ServeHTTP(rec, r)
			var x map[string]any
			_ = json.NewDecoder(rec.Body).Decode(&x) // what is left out then is caught
			delete(x, "says")
			delete(x, "can")
			w.WriteHeader(rec.Code)
			_ = json.NewEncoder(w).Encode(x) // the caller has gone if this fails
			return
		case n.is("the owner is shown the wrong access") && keys:
			shows(w, r, next, func(x map[string]any) { x["access"] = "read" })
			return
		case n.is("the owner is shown the wrong project") && keys:
			shows(w, r, next, func(x map[string]any) { x["project"] = "shop" })
			return
		case n.is("the owner is shown the wrong holder") && keys:
			shows(w, r, next, func(x map[string]any) { x["holder"] = "Claude" })
			return
		case n.is("the owner is shown only a phrase") && requests:
			shows(w, r, next, func(x map[string]any) {
				for field := range x {
					if field != "id" && field != "phrase" {
						delete(x, field)
					}
				}
			})
			return
		case n.is("the owner is shown the wrong end") && requests:
			shows(w, r, next, func(x map[string]any) { x["expires_at"] = x["asked_at"] })
			return
		case n.is("the owner is shown another access than was asked for") && requests:
			shows(w, r, next, func(x map[string]any) { x["access"] = "read" })
			return
		case n.is("a web page can ask") && asks:
			r.Header.Del("Origin")
			r.Header.Del("Sec-Fetch-Site")
		case n.is("one address takes every place") && r.URL.Path == "/v1/connect", n.is("guessing is free") && r.URL.Path == "/v1/connect/key":
			r.RemoteAddr = fmt.Sprintf("192.0.2.%d:1", n.later.Add(1)%250)
		case n.is("a lookalike name is accepted") && r.URL.Path == "/v1/connect":
			var a map[string]any
			_ = json.NewDecoder(r.Body).Decode(&a) // nothing in it is refused as it would be
			a["name"] = fmt.Sprint(a["project"], " ", a["name"])
			raw, _ := json.Marshal(a)
			r.Body = io.NopCloser(bytes.NewReader(raw))
		case n.is("a request is allowed for another project than the owner saw") && r.Method == "POST" && strings.HasPrefix(r.URL.Path, "/v1/requests/"):
			next.ServeHTTP(w, r)
			_, _ = n.db.Exec(`UPDATE access_requests SET state = 'waiting' WHERE state = 'collected' AND allowed_by = ''`) // a fault that fails to happen fails the test
			return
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
		if r.Absent || r.Skipped {
			t.Errorf("%q was not checked", r.Part)
		}
	}
}

// A real server can't be seen to let a day pass. The rest is still checked.
func TestWhatTakesTooLongIsSkipped(t *testing.T) {
	target := start(t, "")
	target.Patience = time.Hour
	for _, r := range accesscheck.Run(profile, target) {
		if want := r.Part == "a request runs out, allowed or not"; r.Skipped != want || len(r.Failed) > 0 {
			t.Errorf("%q: skipped is %v, failed %v", r.Part, r.Skipped, r.Failed)
		}
	}
}

// Every fault is one a real server could have, and each is caught where it is.
func TestWrongServersFail(t *testing.T) {
	for fault, part := range map[string]string{
		"a read key writes":                                           "a read key sees everything and changes nothing",
		"a tool that writes says it only reads":                       "a read key sees everything and changes nothing",
		"a project changes another's things":                          "a write key changes what is its own project's, and nothing else",
		"a write key makes keys":                                      "only the owner makes and removes keys and projects",
		"a report key reports on anything":                            "a report key reports on its one thing, and nothing else",
		"a stopped key still works":                                   "a replaced or removed key stops at the next call",
		"a key in the address works":                                  "no key, or a wrong one, is refused",
		"a key is given out twice":                                    "a key is collected once, by whoever asked, after the owner allows it",
		"anybody answers requests":                                    "only an owner can allow another owner",
		"the last owner can be removed":                               "the last owner key can't be removed",
		"other web pages get in":                                      "another web page is refused",
		"callers need an Accept header":                               "a caller that sends no Accept header and no handshake is answered",
		"keys are printed":                                            "no key is shown, logged or stored",
		"keys are stored":                                             "no key is shown, logged or stored",
		"a tool nobody mentioned removes another's things":            "a write key changes what is its own project's, and nothing else",
		"a removed thing's key still reports":                         "a report key reports on its one thing, and nothing else",
		"the owner is shown the wrong access":                         "the owner is shown every key, whose it is and what it may do",
		"the owner is shown the wrong project":                        "the owner is shown every key, whose it is and what it may do",
		"the owner is shown the wrong holder":                         "the owner is shown every key, whose it is and what it may do",
		"the owner is shown only a phrase":                            "the owner is shown who asks, and for what",
		"the owner is shown another access than was asked for":        "the owner is shown who asks, and for what",
		"a lookalike name is accepted":                                "one project can't pass for another",
		"a request is allowed for another project than the owner saw": "one project can't pass for another",
		"a web page can ask":                                          "a web page can't ask for a key",
		"keys are given out through a proxy":                          "keys are not given out through a proxy unless the server is told to",
		"one address takes every place":                               "one address can't take every waiting place",
		"requests never run out":                                      "a request runs out, allowed or not",
		"a report key waits for ever":                                 "a report key that nobody collects in ten minutes is not given out",
		"the owner is shown the wrong end":                            "the owner is shown who asks, and for what",
		"an agent is not told its access when it connects":            "an agent is told at once which access it has",
		"the server is from before keys were told":                    "an agent is told at once which access it has",
		"a refusal doesn't say why":                                   "a refused call says which access it needs",
		"guessing is free":                                            "guessing is slowed down",
	} {
		t.Run(fault, func(t *testing.T) {
			t.Parallel() // most of it is waiting between tries to collect a key
			p := profile
			p.Untried = map[string]string{"notes_tidy": "it only tidies"} // saying so doesn't make it true
			parts, why := failed(accesscheck.Run(p, start(t, fault)))
			if !slices.Contains(parts, part) {
				t.Errorf("not caught by %q. What failed:\n%s", part, why)
			}
		})
	}
}

// Whoever runs the check on a server from before this is told what it lacks.
func TestAServerFromBeforeIsToldWhatIsMissing(t *testing.T) {
	_, why := failed(accesscheck.Run(profile, start(t, "the server is from before keys were told")))
	for _, want := range []string{
		`GET /v1/me with a read key has no "says", the line that tells an agent which access it has. The server is from before that.`,
		`GET /v1/connect has no "can" for write, the words for what that access lets an agent do.`,
	} {
		if !strings.Contains(why, want) {
			t.Errorf("not told %q. What failed:\n%s", want, why)
		}
	}
}

// A tool that changes something can't be left out of the profile in silence.
func TestEveryToolThatChangesSomethingHasToBeNamed(t *testing.T) {
	_, why := failed(accesscheck.Run(profile, start(t, "a tool nobody mentioned removes another's things")))
	if !strings.Contains(why, "notes_tidy changes something, and the profile does not say") {
		t.Errorf("not caught. What failed:\n%s", why)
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
