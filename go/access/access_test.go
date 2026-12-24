package access

import (
	"database/sql"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

type world struct {
	*testing.T
	*Store
	now   time.Time
	asked []Request
}

func open(t *testing.T, change func(*Config)) *world {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "app.db"))
	if err != nil {
		t.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { _ = db.Close() })
	w := &world{T: t, now: time.Date(2026, 3, 4, 9, 41, 0, 0, time.UTC)}
	cfg := Config{App: "Notes", Prefix: "nt", Now: func() time.Time { return w.now }, Asked: func(r Request) { w.asked = append(w.asked, r) }}
	if change != nil {
		change(&cfg)
	}
	if w.Store, err = Open(db, cfg); err != nil {
		t.Fatal(err)
	}
	return w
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

func (w *world) ask(a Ask) (string, Request) {
	w.Helper()
	secret, r, err := w.Ask(a)
	w.must(err)
	return secret, r
}

var shop = Ask{Project: "shop", Name: "Shop", Access: Write, Holder: "Claude"}

func TestARequestRunsOutBeforeAndAfterItIsAllowed(t *testing.T) {
	w := open(t, nil)
	secret, r := w.ask(shop)
	if len(w.asked) != 1 || w.asked[0].Phrase != r.Phrase || !r.NewProject {
		t.Errorf("the owner was told of %+v", w.asked)
	}
	w.now = w.now.Add(requestLife)
	_, err := w.Answer(r.ID, true, "", "Owner")
	w.is(err, ErrNotFound)
	_, _, err = w.Collect(secret)
	w.is(err, ErrExpired)

	secret, r = w.ask(shop)
	w.now = w.now.Add(requestLife - time.Second)
	_, err = w.Answer(r.ID, true, "", "Owner")
	w.must(err)
	w.now = w.now.Add(requestLife - time.Second) // longer than it had to be allowed
	k, raw, err := w.Collect(secret)
	w.must(err)
	if k.Access != Write || k.Project != "shop" || k.MadeBy != "Owner" || !strings.HasPrefix(raw, "nt_rw_") {
		t.Errorf("collected %+v", k)
	}

	secret, r = w.ask(shop)
	if r.NewProject {
		t.Error("shop is there already")
	}
	_, err = w.Answer(r.ID, true, "", "Owner")
	w.must(err)
	w.now = w.now.Add(requestLife)
	_, _, err = w.Collect(secret)
	w.is(err, ErrExpired)
}

func TestARefusedProjectIsNotAdded(t *testing.T) {
	w := open(t, nil)
	secret, r := w.ask(shop)
	_, err := w.Answer(r.ID, false, "", "Owner")
	w.must(err)
	_, _, err = w.Collect(secret)
	w.is(err, ErrRefused)
	if p, err := w.Projects(); err != nil || len(p) != 0 {
		t.Errorf("projects %v, %v", p, err)
	}
}

func TestAPhraseIsAllowedOnTheServersOwnMachine(t *testing.T) {
	w := open(t, nil)
	secret, r := w.ask(Ask{Access: Owner, Holder: "Mira's Mac"})
	_, err := w.AllowPhrase("wrong-phrase-10", "here")
	w.is(err, ErrNotFound)
	_, err = w.AllowPhrase("  "+strings.ToUpper(r.Phrase)+"\n", "here")
	w.must(err)
	k, _, err := w.Collect(secret)
	w.must(err)
	if k.Access != Owner || k.Project != "" {
		t.Errorf("collected %+v", k)
	}
}

// What the owner reads when they decide can't be dressed up as something else.
func TestTheOwnerIsNotMisled(t *testing.T) {
	w := open(t, nil)
	_, err := w.AddProject("shop", "Shop")
	w.must(err)
	if _, r := w.ask(Ask{Project: "shop", Name: "Your bank", Access: Read, Holder: "x"}); r.ProjectName != "Shop" {
		t.Errorf("a project that is there was shown as %q", r.ProjectName)
	}
	for what, a := range map[string]Ask{
		"another project's name":  {Project: "shop-2", Name: "SHOP", Access: Read, Holder: "x"},
		"two lines":               {Project: "a", Name: "A\nAllowed already", Access: Read, Holder: "x"},
		"hidden characters":       {Project: "a", Name: "A\u202eB", Access: Read, Holder: "x"},
		"a holder that is a page": {Project: "a", Access: Read, Holder: strings.Repeat("x", 81)},
		"no holder":               {Project: "a", Access: Read, Holder: " "},
		"an id with spaces":       {Project: "a b", Access: Read, Holder: "x"},
		"an owner of a project":   {Project: "shop", Access: Owner, Holder: "x"},
		"a report key":            {Project: "shop", Access: Report, Holder: "x"},
	} {
		var input *InputError
		if _, _, err := w.Ask(a); !errors.As(err, &input) {
			t.Errorf("%s: %v", what, err)
		}
	}
	// Two may ask for the same name at once. Only the first allowed gets it.
	_, one := w.ask(Ask{Project: "a", Name: "Same", Access: Read, Holder: "x"})
	_, two := w.ask(Ask{Project: "b", Name: "same", Access: Read, Holder: "x"})
	_, err = w.Answer(one.ID, true, "", "Owner")
	w.must(err)
	if _, err := w.Answer(two.ID, true, "", "Owner"); err == nil {
		t.Error("two projects have the same name")
	}
}

func TestOnlySoManyWait(t *testing.T) {
	w := open(t, nil)
	seen := map[string]bool{}
	for range maxWaiting {
		_, r := w.ask(shop)
		if seen[r.Phrase] {
			t.Errorf("%s twice", r.Phrase)
		}
		seen[r.Phrase] = true
	}
	_, _, err := w.Ask(shop)
	w.is(err, ErrTooMany)
	w.now = w.now.Add(requestLife)
	w.ask(shop)
}

// older is an app's keys from before.
type older struct{ owners int }

func (o *older) Who(raw string) (Key, error) {
	if raw == "old" {
		return Key{ID: "old", Access: Owner, Holder: "Phone", Older: true}, nil
	}
	return Key{}, ErrNoKey
}
func (o *older) List() ([]Key, error)        { return []Key{{ID: "old", Access: Owner, Older: true}}, nil }
func (o *older) Owners(Querier) (int, error) { return o.owners, nil }
func (o *older) Stop(id string) error {
	if id != "old" {
		return ErrNotFound
	}
	o.owners--
	return nil
}

func TestOlderKeysWorkAndCountAsOwners(t *testing.T) {
	o := &older{owners: 1}
	w := open(t, func(c *Config) { c.Older = o })
	k, err := w.Who("old")
	w.must(err)
	if !k.Older || k.Access != Owner {
		t.Errorf("old key is %+v", k)
	}
	mine, _, err := w.MakeKey(Owner, "", "Mac", "x")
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
	writer := Key{Access: Write, Project: "shop", Holder: "Claude"}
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
	if waiting, err := w.Waiting(); err != nil || len(waiting) != 0 {
		t.Errorf("the owner is asked about %v, %v", waiting, err)
	}
}

func TestRemovingAProjectTakesItsRequestsToo(t *testing.T) {
	var gone []string
	w := open(t, func(c *Config) { c.Removed = func(id string) error { gone = append(gone, id); return nil } })
	_, err := w.AddProject("shop", "Shop")
	w.must(err)
	secret, err := w.AllowReport(Key{Access: Write, Project: "shop", Holder: "Claude"}, "backup", "Backup")
	w.must(err)
	_, raw, err := w.MakeKey(Read, "shop", "Claude", "x")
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

func (w *world) post(h http.Handler, path, body string, headers ...string) (int, string) {
	r := httptest.NewRequest("POST", path, strings.NewReader(body))
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return rec.Code, rec.Body.String()
}

func TestGuessingIsSlowAndAskingIsNot(t *testing.T) {
	w := open(t, nil)
	mux := http.NewServeMux()
	w.Handle(mux)
	good := `{"project":"shop","access":"read","holder":"x"}`
	for i := range triesAllowed * 2 {
		if code, body := w.post(mux, "/v1/connect", good); code != 200 {
			t.Fatalf("asking for the %dth time: %d %s", i, code, body)
		}
	}
	for i := range triesAllowed {
		if code, _ := w.post(mux, "/v1/connect/key", fmt.Sprintf(`{"request":"guess%d"}`, i)); code != 400 {
			t.Fatalf("guess %d: %d", i, code)
		}
	}
	if code, _ := w.post(mux, "/v1/connect/key", `{"request":"guess"}`); code != 429 {
		t.Errorf("one guess too many: %d", code)
	}
	w.now = w.now.Add(triesWindow)
	if code, _ := w.post(mux, "/v1/connect", good); code != 200 {
		t.Errorf("five minutes later: %d", code)
	}
}

func TestKeysAreGivenOutThroughAProxyOnlyWhenTheAppSaysSo(t *testing.T) {
	for _, through := range []bool{false, true} {
		w := open(t, func(c *Config) { c.ThroughProxy = through })
		mux := http.NewServeMux()
		w.Handle(mux)
		want := 403
		if through {
			want = 200
		}
		if code, body := w.post(mux, "/v1/connect", `{"project":"shop","access":"read","holder":"x"}`, "X-Forwarded-For", "203.0.113.9"); code != want {
			t.Errorf("through a proxy, allowed %v: %d %s", through, code, body)
		}
	}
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
