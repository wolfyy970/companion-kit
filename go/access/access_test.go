package access

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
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
	now   time.Time
	asked []Request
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

// The owner may be away. What a machine collects by itself needs no day.
func TestTheOwnerHasADay(t *testing.T) {
	c := newCrowd(t, nil)
	if _, body := c.post(c.mux, "/v1/connect", good); !strings.Contains(body, `"expires_in":86400`) {
		t.Errorf("the asker is told %s", body)
	}
	secret, r := c.ask(Ask{Access: Owner, Holder: "Mira's Mac"})
	c.now = c.now.Add(23 * time.Hour)
	_, err := c.Answer(r.ID, true, "", "Owner")
	c.must(err)
	c.now = c.now.Add(23 * time.Hour)
	_, _, err = c.Collect(secret)
	c.must(err)

	report := func(after time.Duration) error {
		secret, err := c.AllowReport(Key{Access: Write, Holder: "Claude"}, "backup", "Backup")
		c.must(err)
		c.now = c.now.Add(after)
		_, _, err = c.Collect(secret)
		return err
	}
	c.must(report(10*time.Minute - time.Second))
	c.is(report(10*time.Minute), ErrExpired)
}

func TestARefusedProjectIsNotAdded(t *testing.T) {
	w := open(t, nil)
	secret, r := w.ask(shop)
	_, err := w.Answer(r.ID, false, "", "Owner")
	w.must(err)
	_, _, err = w.Collect(secret)
	w.is(err, ErrRefused)
	w.now = w.now.Add(23 * time.Hour)
	w.ask(shop) // this tidies up
	_, _, err = w.Collect(secret)
	w.is(err, ErrRefused) // whoever comes back the next day hears it too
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
		"a character nobody sees": {Project: "a", Name: "Sh\u034fop", Access: Read, Holder: "x"},
		"only what nobody sees":   {Project: "a", Name: "\u200d\u200d", Access: Read, Holder: "x"},
		"a blank that is a sign":  {Project: "a", Name: "A\u2800", Access: Read, Holder: "x"},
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
		if _, _, err := w.Ask(Ask{Project: "other", Name: name, Access: Read, Holder: "x"}); !errors.As(err, &input) {
			t.Errorf("%s: %q was accepted (%v)", what, name, err)
		}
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

// Two may ask for the same new project under different names, and the owner may
// have both on the screen. Once there is a project, the other request would be
// for that one, and the owner saw another.
func TestARequestIsOnlyForTheProjectTheOwnerSaw(t *testing.T) {
	for how, add := range map[string]func(*world, Request) error{
		"allowed":                             func(w *world, r Request) error { _, err := w.Answer(r.ID, true, "", "Owner"); return err },
		"allowed on the server's own machine": func(w *world, r Request) error { _, err := w.AllowPhrase(r.Phrase, "here"); return err },
		"added by the owner":                  func(w *world, _ Request) error { _, err := w.AddProject("shop", "Shop"); return err },
		"taken in from the app":               func(w *world, _ Request) error { return w.Adopt(Project{"shop", "Shop", w.now}) },
	} {
		t.Run(how, func(t *testing.T) {
			w := open(t, nil)
			refused, no := w.ask(shop)
			_, err := w.Answer(no.ID, false, "", "Owner")
			w.must(err)
			one, first := w.ask(shop)
			two, second := w.ask(Ask{Project: "shop", Name: "Bakery", Access: Write, Holder: "x"})
			_, mail := w.ask(Ask{Project: "mail", Access: Write, Holder: "x"})
			if !second.NewProject || second.ProjectName != "Bakery" {
				t.Fatalf("the owner sees %+v", second)
			}
			w.must(add(w, first))

			_, err = w.Answer(second.ID, true, "", "Owner")
			w.is(err, ErrNotFound)
			_, _, err = w.Collect(two)
			w.is(err, ErrExpired) // as for one that ran out
			_, _, err = w.Collect(refused)
			w.is(err, ErrRefused)
			if left, err := w.Waiting(); err != nil || len(left) != 1 || left[0].ID != mail.ID {
				t.Errorf("still waiting: %+v, %v", left, err)
			}
			_, _, err = w.Collect(one)
			if strings.HasPrefix(how, "allowed") {
				w.must(err)
			} else {
				w.is(err, ErrExpired)
			}
			// It can ask again, and then the owner sees whose it is.
			if _, r := w.ask(Ask{Project: "shop", Name: "Bakery", Access: Write, Holder: "x"}); r.NewProject || r.ProjectName != "Shop" {
				t.Errorf("asked again, and the owner sees %+v", r)
			}
		})
	}
}

// Projects from before may have one name between them, and only then does the
// owner need more than the name.
func TestTheOwnerIsToldWhenANameIsNotEnough(t *testing.T) {
	w := open(t, nil)
	for id, name := range map[string]string{"shop": "Shop", "shop-2": "SHOP", "mail": "Mail"} {
		w.must(w.Adopt(Project{id, name, w.now}))
	}
	for id, want := range map[string]bool{"shop": true, "shop-2": true, "mail": false, "new": false} {
		_, r := w.ask(Ask{Project: id, Access: Read, Holder: "x"})
		waiting, err := w.Waiting()
		w.must(err)
		for _, r := range []Request{r, w.asked[len(w.asked)-1], waiting[len(waiting)-1]} {
			text, err := json.Marshal(r)
			w.must(err)
			if r.Project != id || strings.Contains(string(text), `"same_name":true`) != want {
				t.Errorf("%s: %s", id, text)
			}
		}
		w.now = w.now.Add(time.Second)
	}
}

func TestOneAddressCantTakeEveryPlace(t *testing.T) {
	c := newCrowd(t, nil)
	_, err := c.AddProject("shop", "Shop") // allowing the first of several for a new one ends the others
	c.must(err)
	for i := range maxAsks {
		c.may(true, "192.0.2.7", "", fmt.Sprintf("ask %d", i))
	}
	c.may(false, "192.0.2.7", "", "one more")
	c.may(true, "192.0.2.8", "", "another machine")
	if len(c.asked) != maxAsks+1 {
		t.Errorf("the owner was told %d times", len(c.asked))
	}
	// Refusing makes no room for more of the same. Allowing does.
	waiting, err := c.Waiting()
	c.must(err)
	_, err = c.Answer(waiting[0].ID, false, "", "Owner")
	c.must(err)
	c.may(false, "192.0.2.7", "", "after one was refused")
	_, err = c.Answer(waiting[1].ID, true, "", "Owner")
	c.must(err)
	c.may(true, "192.0.2.7", "", "after one was allowed")
	c.may(false, "192.0.2.7", "", "and one more")
	// The owner said no for a reason, and an honest agent has to be able to ask
	// again the same day.
	c.now = c.now.Add(refusedLife)
	c.may(true, "192.0.2.7", "", "ten minutes after it was refused")
	c.may(false, "192.0.2.7", "", "while the others are still waiting")
}

// Machines at home share a network, and every link-local address does.
func TestOneMachineDoesNotUseUpItsNeighboursAllowance(t *testing.T) {
	for one, neighbour := range map[string]string{"2001:db8:1:2::1": "2001:db8:1:2::2", "fe80::1%en0": "fe80::2%en0", "192.0.2.7": "192.0.2.8"} {
		c := newCrowd(t, nil)
		for range maxAsks {
			c.may(true, one, "", "asking")
		}
		waiting, err := c.Waiting()
		c.must(err)
		for _, r := range waiting {
			_, err := c.Answer(r.ID, false, "", "Owner")
			c.must(err)
		}
		for range triesAllowed {
			c.send(one, "", "/v1/connect/key", `{"request":"guess"}`)
		}
		c.may(false, one, "", "the one that asked and guessed")
		c.may(true, neighbour, "", "its neighbour")
	}
}

// One machine may have as many addresses as it likes, or invent them when the
// server listens to what a proxy says. An honest request keeps its place all
// the same, whether it was there first or comes when everything is taken.
func TestAnHonestRequestKeepsItsPlace(t *testing.T) {
	many := func(format string) func(int) (string, string) {
		return func(i int) (string, string) { return fmt.Sprintf(format, i+0x100), "" }
	}
	for what, x := range map[string]struct {
		flood          func(int) (addr, says string)
		honest, says   string
		proxied, polls bool // polls says that the flood comes back for each request too
	}{
		"from the same IPv6 network":       {flood: many("2001:db8:1:2::%x"), honest: "2001:db8:1:2::1"},
		"from another IPv6 network":        {flood: many("2001:db8:1:2::%x"), honest: "2001:db8:9:9::1", polls: true},
		"over IPv4":                        {flood: many("2001:db8:1:2::%x"), honest: "192.0.2.1", polls: true},
		"from the same IPv4 network":       {flood: func(i int) (string, string) { return fmt.Sprintf("192.0.2.%d", 2+i%250), "" }, honest: "192.0.2.1"},
		"through the proxy, others direct": {flood: func(i int) (string, string) { return "192.0.2.7", fmt.Sprintf("203.%d.%d.9", i/200, i%200) }, honest: "127.0.0.1", says: "198.51.100.4", proxied: true, polls: true},
	} {
		for _, first := range []bool{true, false} {
			c := newCrowd(t, func(cfg *Config) { cfg.ThroughProxy = x.proxied })
			flood := func(from, to int) {
				for i := from; i < to; i++ {
					addr, says := x.flood(i)
					if _, secret := c.send(addr, says, "/v1/connect", good); x.polls && secret != "" {
						c.send(addr, says, "/v1/connect/key", `{"request":"`+secret+`"}`)
					}
				}
			}
			if !first {
				flood(0, maxWaiting+8)
			}
			code, secret := c.send(x.honest, x.says, "/v1/connect", good)
			if code != 200 {
				t.Fatalf("%s, first=%v: %d", what, first, code)
			}
			poll := func() string {
				c.now = c.now.Add(pollEvery)
				_, _, err := c.Collect(secret)
				return fmt.Sprint(err)
			}
			for round := range 3 {
				if got := poll(); got != ErrPending.Error() {
					t.Errorf("%s, first=%v: lost its place after %d more (%s)", what, first, round*maxWaiting, got)
					break
				}
				flood((2+round)*maxWaiting, (3+round)*maxWaiting)
			}
			waiting, err := c.Waiting()
			c.must(err)
			if len(waiting) != maxWaiting || len(c.asked) > maxWaiting {
				t.Errorf("%s, first=%v: %d are waiting, and the owner was told %d times", what, first, len(waiting), len(c.asked))
			}
		}
	}
}

const good = `{"project":"shop","access":"read","holder":"x"}`

// crowd is a server that many machines ask.
type crowd struct {
	*world
	mux *http.ServeMux
}

func newCrowd(t *testing.T, change func(*Config)) *crowd {
	c := &crowd{open(t, change), http.NewServeMux()}
	c.Handle(c.mux)
	return c
}

// send makes one call from an address, which says it is for another when says
// is not empty.
func (c *crowd) send(addr, says, path, body string) (code int, secret string) {
	r := httptest.NewRequest("POST", path, strings.NewReader(body))
	r.RemoteAddr = net.JoinHostPort(addr, "4000")
	if says != "" {
		r.Header.Set("X-Forwarded-For", says)
	}
	c.now = c.now.Add(time.Millisecond) // so that they are listed in order
	rec := httptest.NewRecorder()
	c.mux.ServeHTTP(rec, r)
	var a struct{ Request string }
	_ = json.Unmarshal(rec.Body.Bytes(), &a) // a refusal has none
	return rec.Code, a.Request
}

func (c *crowd) may(want bool, addr, says, what string) {
	c.Helper()
	if code, _ := c.send(addr, says, "/v1/connect", good); (code == 200) != want || !want && code != 429 {
		c.Errorf("%s, from %s: %d", what, addr, code)
	}
}

// Behind a proxy every caller has the proxy's address. The last one it names
// is the one it saw. The ones before are what the caller claims.
func TestBehindAProxyEachCallerCountsForItself(t *testing.T) {
	c := newCrowd(t, func(c *Config) { c.ThroughProxy = true })
	for i := range maxAsks {
		c.may(true, "127.0.0.1", fmt.Sprintf("198.51.100.%d, 203.0.113.9", i), "asking")
	}
	c.may(false, "127.0.0.1", "198.51.100.77, 203.0.113.9", "one more from the same caller")
	c.may(true, "127.0.0.1", "203.0.113.10", "another caller")
	// Somebody who gets past the proxy can't use up a caller's allowance.
	for range triesAllowed {
		c.send("192.0.2.7", "203.0.113.10", "/v1/connect/key", `{"request":"guess"}`)
	}
	c.may(true, "127.0.0.1", "203.0.113.10", "a caller somebody else named")
	c.may(true, "192.0.2.7", "nobody", "a name that is no address")
}

// A site can point its own name at the server, and then its page looks like the
// server's own. Programs are let in by any name.
func TestAWebPageCantAsk(t *testing.T) {
	w := open(t, nil)
	mux := http.NewServeMux()
	w.Handle(mux)
	ask := func(host string, headers ...string) int {
		r := httptest.NewRequest("POST", "/v1/connect", strings.NewReader(`{"project":"shop","access":"read","holder":"x"}`))
		r.Host = host
		for i := 0; i+1 < len(headers); i += 2 {
			r.Header.Set(headers[i], headers[i+1])
		}
		rec := httptest.NewRecorder()
		Guard(mux).ServeHTTP(rec, r)
		return rec.Code
	}
	for what, headers := range map[string][]string{
		"a page":                  {"Origin", "http://elsewhere.example", "Sec-Fetch-Site", "same-origin"},
		"one in an older browser": {"Origin", "http://elsewhere.example"},
		"one with no origin":      {"Sec-Fetch-Site", "same-origin"},
	} {
		if code := ask("elsewhere.example", headers...); code != 403 {
			t.Errorf("%s: %d", what, code)
		}
	}
	for _, host := range []string{"192.0.2.10:8090", "tower.local:8090", "tower:8090", "notes.home.arpa"} {
		if code := ask(host); code != 200 {
			t.Errorf("a program at %s: %d", host, code)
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
	secret, err := w.AllowReport(Key{Access: Write, Project: "shop", Holder: "Claude"}, "backup", "Backup")
	w.must(err)
	k, raw, err := w.Collect(secret)
	w.must(err)
	if k.Project != "shop" {
		t.Errorf("collected for %q", k.Project)
	}
	listed := func() string {
		keys, err := w.Keys()
		w.must(err)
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
	secret, r := w.ask(Ask{Project: "shop", Name: "x", Access: Write, Holder: "Claude"})
	if r.NewProject || r.ProjectName != long {
		t.Errorf("asking for it shows %+v", r)
	}
	_, err = w.Answer(r.ID, true, "", "Owner")
	w.must(err)
	k, _, err := w.Collect(secret)
	w.must(err)
	if k.Project != "shop" {
		t.Errorf("a key for %q", k.Project)
	}
	w.must(w.RemoveProject("shop"))
	var input *InputError
	if err := w.Adopt(Project{ID: "Not an id", Name: "x"}); !errors.As(err, &input) {
		t.Errorf("a project nobody could ask for: %v", err)
	}
}

// An owner who goes back to an older version of the app, removes a project there
// and adds another under its id, leaves the kit with the first. Nobody who was
// let into that one gets into the second.
func TestAProjectInTheIDOfAnotherHasNoneOfItsKeys(t *testing.T) {
	var gone []string
	w := open(t, func(c *Config) { c.Removed = func(id string) error { gone = append(gone, id); return nil } })
	key := func(access, project string) string {
		_, raw, err := w.MakeKey(access, project, "Claude", "Owner")
		w.must(err)
		return raw
	}
	first, mail := Project{"shop", "Shop", w.now}, Project{"mail", "Mail", w.now}
	for _, p := range []Project{first, mail} {
		w.must(w.Adopt(p))
	}
	stop, keep := []string{key(Write, "shop"), key(Read, "shop")}, []string{key(Write, "mail"), key(Owner, "")}
	allowed, r := w.ask(shop)
	_, err := w.Answer(r.ID, true, "", "Owner")
	w.must(err)
	waiting, seen := w.ask(shop)
	_, other := w.ask(Ask{Project: "mail", Access: Read, Holder: "x"})
	works := func(raws []string, want error) {
		t.Helper()
		for _, raw := range raws {
			_, err := w.Key(raw)
			w.is(err, want)
		}
	}

	w.now = w.now.Add(time.Minute)
	second := Project{"shop", "Another shop", w.now}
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
	for _, secret := range []string{allowed, waiting} {
		_, _, err := w.Collect(secret)
		w.is(err, ErrExpired)
	}
	_, err = w.Answer(seen.ID, true, "", "Owner")
	w.is(err, ErrNotFound)
	if left, err := w.Waiting(); err != nil || len(left) != 1 || left[0].ID != other.ID {
		t.Errorf("the owner is asked about %+v, %v", left, err)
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
		w.must(w.Adopt(Project{"shop", "Shop", at}))
		_, raw, err := w.MakeKey(Write, "shop", "Claude", "Owner")
		w.must(err)
		secret, _ := w.ask(shop)
		w.must(w.Adopt(Project{"shop", "Shop", x.time}))
		wantKey, wantRequest := error(nil), ErrPending
		if !x.same {
			wantKey, wantRequest = ErrNoKey, ErrExpired
		}
		if _, err := w.Key(raw); !errors.Is(err, wantKey) {
			t.Errorf("%s: the key: %v, want %v", what, err, wantKey)
		}
		if _, _, err := w.Collect(secret); !errors.Is(err, wantRequest) {
			t.Errorf("%s: the request: %v, want %v", what, err, wantRequest)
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
	w.must(w.Adopt(Project{"shop", "Shop", w.now}))
	_, raw, err := w.MakeKey(Write, "shop", "Claude", "Owner")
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
	_, r := w.ask(Ask{Project: "mail", Name: "Mail", Access: Read, Holder: "x"})
	if len(told) != 1 {
		t.Errorf("told before the owner answered: %+v", told)
	}
	_, err = w.Answer(r.ID, true, "", "Owner")
	w.must(err)
	_, r = w.ask(Ask{Project: "mail", Access: Read, Holder: "y"}) // there already
	_, err = w.Answer(r.ID, true, "", "Owner")
	w.must(err)
	w.must(w.Adopt(Project{"old", "Old", w.now}))
	if len(told) != 2 || told[0].ID != "shop" || told[1].ID != "mail" || told[1].Name != "Mail" {
		t.Errorf("told of %+v", told)
	}

	full = errors.New("the disk is full")
	_, err = w.AddProject("late", "Late")
	w.is(err, full)
	projects, err := w.Projects()
	w.must(err)
	if len(projects) != 3 {
		t.Errorf("a project the app could not keep is there: %+v", projects)
	}
}

func TestTheGuideSaysWhereToKeepTheKey(t *testing.T) {
	if g := open(t, nil).Guide("http://notes"); !strings.Contains(g, "mkdir -p ~/.notes\n") || !strings.Contains(g, "-o ~/.notes/shop.key") {
		t.Errorf("without a folder: %s", g)
	}
	g := open(t, func(c *Config) { c.Folder = "~/.notes-keys" }).Guide("http://notes")
	if strings.Contains(g, "~/.notes/") || strings.Contains(g, "{") && strings.Contains(g, "{folder}") || strings.Count(g, "~/.notes-keys/shop.key") != 3 {
		t.Errorf("with one: %s", g)
	}
}

func TestAnOlderKeyThatIsNoneOfTheFourOpensNothingHere(t *testing.T) {
	w := open(t, func(c *Config) { c.Older = &limited{} })
	mux := http.NewServeMux()
	w.Handle(mux)
	for _, path := range []string{"/v1/projects", "/v1/connect", "/v1/keys", "/v1/requests"} {
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Authorization", "Bearer old")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, r)
		if rec.Code != 403 {
			t.Errorf("GET %s: %d", path, rec.Code)
		}
	}
}

type limited struct{ older }

func (limited) Who(string) (Key, error) { return Key{ID: "old", Holder: "bot", Older: true}, nil }

// forgetful gives up older keys without saying that they are.
type forgetful struct{ older }

func (forgetful) Who(string) (Key, error) {
	return Key{ID: "old", Access: Owner, Holder: "Phone"}, nil
}

func TestAnOlderKeyThatIsNotSaidToBeOneGivesNothingOut(t *testing.T) {
	w := open(t, func(c *Config) { c.Older = &forgetful{older{owners: 1}} })
	k, err := w.Who("old")
	w.must(err)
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

func TestOnlySoManyWait(t *testing.T) {
	w := open(t, nil)
	first, _ := w.ask(shop)
	seen := map[string]bool{}
	for range maxWaiting {
		w.now = w.now.Add(time.Second)
		_, r := w.ask(shop)
		if seen[r.Phrase] {
			t.Errorf("%s twice", r.Phrase)
		}
		seen[r.Phrase] = true
	}
	waiting, err := w.Waiting()
	w.must(err)
	if len(waiting) != maxWaiting {
		t.Errorf("%d are waiting", len(waiting))
	}
	_, _, err = w.Collect(first)
	w.is(err, ErrNoKey)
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
func (o *older) Works(_ Querier, k Key) error {
	if k.ID != "old" || o.owners < 1 {
		return ErrNoKey
	}
	return nil
}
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
	var w *world
	w = open(t, func(c *Config) {
		c.Removed = func(id string) error {
			gone = append(gone, id)
			return w.StopReports("backup")
		}
	})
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

// Clocks are put back, by hand or by a server that starts without the time.
func TestWhatIsEndedStaysEndedWhateverTheClockSays(t *testing.T) {
	for how, end := range map[string]func(*world) error{
		"replaced": func(w *world) error { return w.Adopt(Project{"shop", "Another shop", w.now}) },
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
			waiting, seen := w.ask(shop)
			allowed, yes := w.ask(shop)
			_, err := w.Answer(yes.ID, true, "", "Owner")
			w.must(err)
			refused, no := w.ask(shop)
			_, err = w.Answer(no.ID, false, "", "Owner")
			w.must(err)

			w.now = w.now.Add(time.Minute)
			w.must(end(w))
			for _, now := range []time.Time{w.now, seen.AskedAt, seen.AskedAt.Add(-time.Second), before} {
				w.now = now
				for secret, want := range map[string]error{waiting: ErrExpired, allowed: ErrExpired, refused: ErrRefused} {
					if _, _, err := w.Collect(secret); !errors.Is(err, want) {
						t.Errorf("at %s: collecting: %v, want %v", now, err, want)
					}
				}
				if left, err := w.Waiting(); err != nil || len(left) != 0 {
					t.Errorf("at %s: the owner is asked about %+v, %v", now, left, err)
				}
				_, err := w.Answer(seen.ID, true, "", "Owner")
				w.is(err, ErrNotFound)
				if keys, err := w.Keys(); err != nil || len(keys) != 0 {
					t.Errorf("at %s: the keys are %+v, %v", now, keys, err)
				}
			}
		})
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
	owner, ownerKey, err := w.MakeKey(Owner, "", "Mira's Mac", "x")
	w.must(err)
	w.must(add(w, "shop", "Shop"))
	w.must(add(w, "mail", "Mail"))
	projects, err := w.Projects()
	w.must(err)
	here := projects[1]
	old, _, err := w.MakeKey(Write, "shop", "Claude", "x")
	w.must(err)
	waiting, seen := w.ask(shop)
	allowed, yes := w.ask(shop)
	_, err = w.Answer(yes.ID, true, "", "Owner")
	w.must(err)

	held := 0
	during = func() {
		if held++; held > 1 {
			return // "removing it once more" got through
		}
		for what, give := range map[string]func() error{
			"making a key":          func() error { _, _, err := w.MakeKey(Read, "shop", "x", "x"); return err },
			"asking":                func() error { _, _, err := w.Ask(shop); return err },
			"adding":                func() error { return add(w, "shop", "Another shop") },
			"adopting it":           func() error { return w.Adopt(here) },
			"adopting another":      func() error { return w.Adopt(Project{"shop", "Another shop", w.now.Add(1)}) },
			"a key that reports":    func() error { _, err := w.AllowReport(old, "backup", "Backup"); return err },
			"removing it once more": func() error { return w.RemoveProject("shop") },
		} {
			if err := give(); err == nil || !strings.Contains(err.Error(), why) {
				t.Errorf("%s: %v", what, err)
			}
		}
		_, err := w.Answer(seen.ID, true, "", "Owner")
		w.is(err, ErrNotFound)
		_, err = w.AllowPhrase(seen.Phrase, "here")
		w.is(err, ErrNotFound)
		_, _, err = w.ReplaceKey(old.ID, "Owner")
		w.is(err, ErrNotFound)
		for _, secret := range []string{waiting, allowed} {
			_, _, err := w.Collect(secret)
			w.is(err, ErrExpired)
		}
		for path, body := range map[string]string{"/v1/connect": good, "/v1/keys": `{"access":"read","project":"shop","holder":"x"}`, "/v1/projects": `{"id":"shop","name":"Another shop"}`} {
			if code, said := w.post(mux, path, body, "Authorization", "Bearer "+ownerKey); code != 409 || !strings.Contains(said, why) {
				t.Errorf("POST %s: %d %s", path, code, said)
			}
		}
		if keys, err := w.Keys(); err != nil || len(keys) != 1 || keys[0].ID != owner.ID {
			t.Errorf("the keys are %+v, %v", keys, err)
		}
		// An honest agent that keeps asking is not one that guesses.
		for range triesAllowed {
			w.post(mux, "/v1/connect", good)
		}
		if code, said := w.post(mux, "/v1/connect", `{"project":"mail","access":"read","holder":"x"}`); code != 200 {
			t.Errorf("asking for another project: %d %s", code, said)
		}
		_, _, err = w.MakeKey(Read, "mail", "x", "x")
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
	if _, r := w.ask(shop); !r.NewProject {
		t.Errorf("asked again, and the owner sees %+v", r)
	}
	w.must(add(w, "shop", "Another shop"))
	_, _, err = w.MakeKey(Read, "shop", "x", "x")
	w.must(err)
}

// A call can be under way when the owner removes the key it came in with.
func TestAnOwnerKeyThatWasStoppedGivesNothingOut(t *testing.T) {
	for what, call := range map[string]func(reader Key, r Request) (path, body string){
		"making a key":       func(Key, Request) (string, string) { return "/v1/keys", `{"access":"owner","holder":"x"}` },
		"replacing a key":    func(k Key, _ Request) (string, string) { return "/v1/keys/" + k.ID + "/replace", "" },
		"allowing a request": func(_ Key, r Request) (string, string) { return "/v1/requests/" + r.ID, `{"allow":true}` },
	} {
		for _, stopped := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, stopped=%t", what, stopped), func(t *testing.T) {
				var w *world
				var lookedUp func() // the clock is read right after a key is looked up
				w = open(t, func(c *Config) {
					c.Now = func() time.Time {
						if do := lookedUp; do != nil {
							lookedUp = nil
							do()
						}
						return w.now
					}
				})
				mux := http.NewServeMux()
				w.Handle(mux)
				w.must(add(w, "shop", "Shop"))
				_, _, err := w.MakeKey(Owner, "", "Mira's Mac", "x")
				w.must(err)
				lost, raw, err := w.MakeKey(Owner, "", "Lost phone", "x")
				w.must(err)
				reader, _, err := w.MakeKey(Read, "shop", "Claude", "x")
				w.must(err)
				_, asked := w.ask(shop)
				path, body := call(reader, asked)
				if stopped {
					lookedUp = func() { w.must(w.RemoveKey(lost.ID)) }
				}
				code, said := w.post(mux, path, body, "Authorization", "Bearer "+raw)
				if !stopped {
					if code != 200 && code != 201 {
						t.Errorf("a key that works: %d %s", code, said)
					}
					return
				}
				if code != 401 {
					t.Errorf("got %d, want 401", code)
				}
				if keys, err := w.Keys(); err != nil || len(keys) != 2 || keys[0].ID != reader.ID && keys[1].ID != reader.ID {
					t.Errorf("the keys are %+v, %v", keys, err)
				}
				if waiting, err := w.Waiting(); err != nil || len(waiting) != 1 {
					t.Errorf("waiting are %+v, %v", waiting, err)
				}
			})
		}
	}
}

// The same goes for a key from before the kit, which only the app can look up.
func TestAnOlderKeyThatWasStoppedGivesNothingOut(t *testing.T) {
	for what, call := range map[string]func(w *world, by, reader Key, r Request) error{
		"make a key": func(w *world, by, _ Key, _ Request) error {
			_, _, err := w.makeKey(by, Owner, "", "x")
			return err
		},
		"replace a key": func(w *world, by, reader Key, _ Request) error {
			_, _, err := w.replaceKey(by, reader.ID)
			return err
		},
		"allow a request": func(w *world, by, _ Key, r Request) error {
			_, err := w.answer(by, withID(r.ID), true, "")
			return err
		},
		"ask for a report key": func(w *world, by, _ Key, _ Request) error {
			_, err := w.AllowReport(by, "backup", "Backup")
			return err
		},
	} {
		t.Run(what, func(t *testing.T) {
			o := &older{owners: 1}
			w := open(t, func(c *Config) { c.Older = o })
			w.must(add(w, "shop", "Shop"))
			reader, _, err := w.MakeKey(Read, "shop", "Claude", "x")
			w.must(err)
			_, asked := w.ask(shop)
			by, err := w.Who("old")
			w.must(err)

			o.owners = 0 // stopped by another call, after this one was let in
			w.is(call(w, by, reader, asked), ErrNoKey)
			if keys, err := w.Keys(); err != nil || !slices.ContainsFunc(keys, func(k Key) bool { return k.ID == reader.ID }) {
				t.Errorf("the keys are %+v, %v", keys, err)
			}
			if waiting, err := w.Waiting(); err != nil || len(waiting) != 1 {
				t.Errorf("waiting are %+v, %v", waiting, err)
			}

			o.owners = 1
			w.must(call(w, by, reader, asked))
		})
	}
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
			_, before, err := w.MakeKey(Write, "shop", "Claude", "x")
			w.must(err)
			allowed, r := w.ask(shop)
			_, err = w.Answer(r.ID, true, "", "Owner")
			w.must(err)
			func() {
				defer func() { _ = recover() }()
				w.is(w.RemoveProject("shop"), full)
			}()
			if projects, err := w.Projects(); err != nil || len(projects) != 1 {
				t.Errorf("projects %+v, %v", projects, err)
			}
			if keys, err := w.Keys(); err != nil || len(keys) != 0 {
				t.Errorf("keys %+v, %v", keys, err)
			}
			_, _, err = w.Collect(allowed)
			w.is(err, ErrExpired)

			// The owner may keep it after all, and remove it later.
			_, r = w.ask(shop)
			if r.NewProject {
				t.Error("it is there, and the owner is asked about a new one")
			}
			_, after, err := w.MakeKey(Write, "shop", "Claude", "x")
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
// finds when it starts again.
func TestAServerThatDiesWhileItRemovesAProject(t *testing.T) {
	left := filepath.Join(t.TempDir(), "left.db")
	var w *world
	w = open(t, func(c *Config) {
		c.Removed = func(string) error { _, err := w.db.Exec(`VACUUM INTO ?`, left); return err }
	})
	w.must(add(w, "shop", "Shop"))
	_, raw, err := w.MakeKey(Write, "shop", "Claude", "x")
	w.must(err)
	allowed, r := w.ask(shop)
	_, err = w.Answer(r.ID, true, "", "Owner")
	w.must(err)
	w.must(w.RemoveProject("shop"))

	w = openAt(t, left, 1, nil)
	if projects, err := w.Projects(); err != nil || len(projects) != 1 || projects[0].ID != "shop" {
		t.Errorf("projects %+v, %v", projects, err)
	}
	if keys, err := w.Keys(); err != nil || len(keys) != 0 {
		t.Errorf("keys %+v, %v", keys, err)
	}
	_, err = w.Key(raw)
	w.is(err, ErrNoKey)
	_, _, err = w.Collect(allowed)
	w.is(err, ErrExpired)
	w.must(w.RemoveProject("shop"))
	if projects, err := w.Projects(); err != nil || len(projects) != 0 {
		t.Errorf("projects %+v, %v", projects, err)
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

// A key may be half made when the project's removal begins. Either it is
// stopped with the others, or it is not made.
func TestAKeyThatIsHalfMadeDoesNotSlipThrough(t *testing.T) {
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

			half, goOn := make(chan struct{}), make(chan struct{})
			wait := func() { close(half); <-goOn }
			pause.Store(&wait)
			type result struct {
				raw string
				err error
			}
			made := make(chan result, 1)
			go func() {
				_, raw, err := w.MakeKey(Write, "shop", "Claude", "x")
				made <- result{raw, err}
			}()
			<-half // it has seen that the project is there, and written nothing
			removed := make(chan error, 1)
			go func() { removed <- w.RemoveProject("shop") }()
			select {
			case <-letting:
			case <-time.After(300 * time.Millisecond): // it waits for the key, as it should
			}
			close(goOn)
			key := <-made
			select {
			case <-letting:
			case err := <-removed:
				t.Fatalf("the project was not removed: %v", err)
			}
			if key.err == nil {
				_, err := w.Key(key.raw)
				w.is(err, ErrNoKey)
			}
			if keys, err := w.Keys(); err != nil || len(keys) != 0 {
				t.Errorf("while the app lets go: keys %+v, %v", keys, err)
			}
			close(finish)
			w.must(<-removed)
			t.Logf("the key that was half made: %v", key.err)
		})
	}
}

// Many ask for keys all the while a project is removed.
func TestNoKeyIsMadeBetweenTheCheckAndTheSweep(t *testing.T) {
	for what, d := range databases {
		t.Run(what, func(t *testing.T) {
			var once sync.Once
			letting, finish := make(chan struct{}), make(chan struct{})
			w := openAt(t, "file:"+filepath.Join(t.TempDir(), "app.db")+d.options, d.connections, func(c *Config) {
				c.Removed = func(string) error { once.Do(func() { close(letting) }); <-finish; return nil }
			})
			w.must(add(w, "shop", "Shop"))
			var (
				wg    sync.WaitGroup
				stop  atomic.Bool
				tries atomic.Int64
				mu    sync.Mutex
				made  []string
			)
			for range 4 {
				wg.Go(func() {
					for !stop.Load() {
						_, raw, err := w.MakeKey(Write, "shop", "Claude", "x")
						tries.Add(1)
						if err == nil {
							mu.Lock()
							made = append(made, raw)
							mu.Unlock()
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
			if keys, err := w.Keys(); err != nil || len(keys) != 0 {
				t.Errorf("while the app lets go there are %d keys, %v", len(keys), err)
			}
			close(finish)
			w.must(<-removed)
			stop.Store(true)
			wg.Wait()
			if len(made) == 0 {
				t.Error("no key was made at all, so this proves nothing")
			}
			for _, raw := range made {
				_, err := w.Key(raw)
				w.is(err, ErrNoKey)
			}
		})
	}
}

// An earlier version could leave a key behind when it removed a project.
func TestAKeyThatWasLeftBehindIsNotTheNextProjects(t *testing.T) {
	w := open(t, nil)
	w.must(add(w, "shop", "Shop"))
	_, left, err := w.MakeKey(Write, "shop", "Claude", "Owner")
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

func TestGuessingIsSlowAndAskingIsNot(t *testing.T) {
	w := open(t, nil)
	mux := http.NewServeMux()
	w.Handle(mux)
	for i := range maxAsks {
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
	if code, _ := w.post(mux, "/v1/connect/key", `{"request":"guess"}`); code != 400 {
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
