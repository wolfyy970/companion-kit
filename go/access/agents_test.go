package access

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func (w *world) register(k Key, apps string) (Key, error) {
	w.Helper()
	r := Registration{Agent: "shop-helper", RunsIn: "Terminal, shop"}
	w.must(json.Unmarshal([]byte(apps), &r.Apps))
	return w.Register(k, "", r)
}

// calls is one call with a key, and with more headers in pairs.
func (w *world) calls(raw string, headers ...string) (Key, error) {
	r := httptest.NewRequest("GET", "/", nil)
	r.Header.Set("Authorization", "Bearer "+raw)
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	return w.Caller(r)
}

func (w *world) agents() []Agent {
	w.Helper()
	all, err := w.Agents()
	w.must(err)
	return all
}

func TestAllAgentsHaveOneKeyForReadAndOneForWrite(t *testing.T) {
	for what, d := range databases {
		t.Run(what, func(t *testing.T) {
			name := filepath.Join(t.TempDir(), "app.db")
			w := openAt(t, "file:"+name+d.options, d.connections, func(c *Config) { c.KeyFile = name + "-keys" })
			var (
				wg   sync.WaitGroup
				raws = make([]string, 6)
			)
			for i := range raws { // a double press, and more
				wg.Go(func() {
					var err error
					if _, raws[i], err = w.AgentKey(Read, "Owner"); err != nil {
						t.Error(err)
					}
				})
			}
			wg.Wait()
			_, write, err := w.AgentKey(Write, "Owner")
			w.must(err)
			if len(slices.Compact(raws)) != 1 || !strings.HasPrefix(raws[0], "nt_ro_") || !strings.HasPrefix(write, "nt_rw_") {
				t.Errorf("copied %d different keys", len(slices.Compact(raws)))
			}
			if info, err := os.Stat(name + "-keys"); err != nil || info.Mode().Perm() != 0o600 {
				t.Errorf("the file they are kept in: %v, %v", info, err)
			}
			keys, err := w.Keys()
			w.must(err)
			if len(keys) != 2 || !keys[0].Shared || !keys[1].Shared || keys[0].Older {
				t.Errorf("the keys are %+v", keys)
			}
			w = openAt(t, "file:"+name+d.options, d.connections, func(c *Config) { c.KeyFile = name + "-keys" }) // the server starts again
			if _, raw, err := w.AgentKey(Read, "Owner"); err != nil || raw != raws[0] {
				t.Errorf("after a start it is another key, %v", err)
			}
		})
	}
	w := open(t, nil)
	for _, access := range []string{Owner, Report, ""} {
		if _, _, err := w.AgentKey(access, "Owner"); err == nil {
			t.Errorf("a key for all agents with %q access", access)
		}
	}
}

func TestAnAgentRegistersBeforeAnythingElse(t *testing.T) {
	w := open(t, nil)
	w.must(add(w, "shop", "Shop"))
	_, raw, err := w.AgentKey(Write, "Owner")
	w.must(err)
	for _, id := range []string{"", "agent_nobody"} {
		k, err := w.calls(raw, AgentHeader, id)
		w.must(err)
		if !k.Unregistered() || k.Sees() || k.Changes() || k.MayChange("shop") {
			t.Errorf("before it registers: %+v", k)
		}
		if err := w.NotAllowed(k, Read); !errors.Is(err, ErrNotAllowed) || !strings.Contains(err.Error(), "send PUT /v1/me") || strings.Contains(err.Error(), "This needs") {
			t.Errorf("refused with %v", err)
		}
		_, err = w.AllowReport(k, "backup", "Backup")
		w.is(err, ErrNotAllowed)
	}

	shared, err := w.Who(raw)
	w.must(err)
	var apps AppList
	w.must(json.Unmarshal([]byte(`["shop", {"name":"Recipe Book","repo":"https://github.com/Example/recipe-book.git"}, "shop"]`), &apps))
	first, err := w.Register(shared, "a session", Registration{Apps: apps, Agent: " shop-helper ", RunsIn: "Terminal, shop", Purpose: "Watches why tests fail"})
	w.must(err)
	for _, headers := range [][]string{{AgentHeader, first.Agent}, {"Mcp-Session-Id", "a session"}} {
		k, err := w.calls(raw, headers...)
		w.must(err)
		if k.Unregistered() || !k.Sees() || k.Agent != first.Agent || k.Holder != "shop-helper" || k.RunsIn != "Terminal, shop" || !slices.Equal(k.Apps, []string{"shop", "recipe-book"}) {
			t.Errorf("by %s it is %+v", headers[0], k)
		}
		for project, want := range map[string]bool{"shop": true, "recipe-book": true, "mail": false, "": false} {
			if k.MayChange(project) != want {
				t.Errorf("may change what is %q's: %v", project, !want)
			}
		}
	}
	if k, err := w.calls(raw, "Mcp-Session-Id", "another"); err != nil || !k.Unregistered() {
		t.Errorf("in a session of its own: %+v, %v", k, err)
	}

	// The same name in the same place is the same agent, and may put its apps right.
	w.must(w.SeenAgent(first.Agent))
	again, err := w.register(shared, `["shop"]`)
	w.must(err)
	if all := w.agents(); again.Agent != first.Agent || len(all) != 1 || all[0].New || all[0].Purpose != "" || !slices.Equal(all[0].Apps, []string{"shop"}) || all[0].Access != Write {
		t.Errorf("registered again: %+v", all)
	}
	other, err := w.Register(shared, "", Registration{Apps: AppList{{ID: "shop"}}, Agent: "shop-helper", RunsIn: "Claude Code, the laptop"})
	w.must(err)
	if all := w.agents(); other.Agent == first.Agent || len(all) != 2 || !all[0].New && !all[1].New {
		t.Errorf("elsewhere: %+v", all)
	}

	w.must(w.RemoveProject("shop"))
	if k, err := w.calls(raw, AgentHeader, first.Agent); err != nil || !k.Unregistered() {
		t.Errorf("its only app is gone, and it is %+v, %v", k, err)
	}
	_, err = w.AllowReport(again, "backup", "Backup") // it was let in when it had one
	var input *InputError
	if !errors.As(err, &input) {
		t.Errorf("for an app it has no more: %v", err)
	}
}

// "See everything. Change nothing." Registering is no way around that.
func TestAReadKeyRegistersAndChangesNothing(t *testing.T) {
	w := open(t, func(c *Config) {
		c.Added = func(_ *sql.Tx, p Project) error {
			if p.ID != "shop" && p.ID != "mail" {
				t.Errorf("the app was told of %+v", p)
			}
			return nil
		}
	})
	mux := http.NewServeMux()
	w.Handle(mux)
	w.must(add(w, "shop", "Shop"))
	writes, _, err := w.AgentKey(Write, "Owner")
	w.must(err)
	_, err = w.register(writes, `[{"name":"Mail","repo":"mira/mail"}]`)
	w.must(err)
	before, err := w.Projects()
	w.must(err)
	reads, raw, err := w.AgentKey(Read, "Owner")
	w.must(err)
	put := func(apps string) (int, string) {
		r := httptest.NewRequest("PUT", "/v1/me", strings.NewReader(`{"agent":"looker","runs_in":"Terminal","apps":`+apps+`}`))
		r.Header.Set("Authorization", "Bearer "+raw)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, r)
		return rec.Code, rec.Body.String()
	}

	for apps, want := range map[string]string{
		`["shop"]`: `"apps":["shop"]`,
		`["shop",{"name":"MAIL"},{"name":"The post","repo":"https://github.com/mira/mail"}]`: `"apps":["shop","mail"]`,
		`[{"name":"shop","repo":"somebody/else"}]`:                                           `"apps":["shop"]`, // found by its name, and it stays as it is
	} {
		if code, said := put(apps); code != 200 || !strings.Contains(said, want) {
			t.Errorf("%s: got %d %s, want %s", apps, code, said, want)
		}
	}
	for _, apps := range []string{`[{"name":"Books"}]`, `["shop",{"name":"Books","repo":"mira/books"}]`, `[{"name":"Mail","repo":"somebody/else"}]`} {
		code, said := put(apps)
		for _, want := range []string{"needs WRITE access. You have READ access to Notes.", "known_apps", "ask the owner to add"} {
			if code != 403 || !strings.Contains(said, want) {
				t.Errorf("%s: got %d %s, want 403 with %q", apps, code, said, want)
			}
		}
	}
	if code, said := put(`["books"]`); code != 400 || !strings.Contains(said, "With read access you can't add one") {
		t.Errorf("an id that isn't there: got %d %s", code, said)
	}
	if now, err := w.Projects(); err != nil || !slices.Equal(now, before) {
		t.Errorf("there was %+v, and there is %+v, %v", before, now, err)
	}
	if me, err := w.Me(reads); err != nil || !strings.Contains(fmt.Sprint(me["next"]), "With read access you can't add one") {
		t.Errorf("it is told %v, %v", me["next"], err)
	}
	// Whoever works on it still comes to the one that is here.
	if k, err := w.register(writes, `[{"name":"Shop","repo":"mira/shop"}]`); err != nil || !slices.Equal(k.Apps, []string{"shop"}) {
		t.Errorf("the agent that works on it has %v, %v", k.Apps, err)
	}
}

// A name and a place can be guessed, and an id is no secret. So what counts is the
// access: nobody with the read key touches what an agent with the write key has.
func TestAReadKeyCantTakeOverAnAgentThatWrites(t *testing.T) {
	w := open(t, nil)
	for _, id := range []string{"shop", "mail"} {
		w.must(add(w, id, strings.ToUpper(id)))
	}
	writes, writeKey, err := w.AgentKey(Write, "Owner")
	w.must(err)
	reads, readKey, err := w.AgentKey(Read, "Owner")
	w.must(err)
	writer, err := w.Register(writes, "its session", Registration{Apps: AppList{{ID: "shop"}}, Agent: "shop-helper", RunsIn: "Terminal, shop", Purpose: "Repairs"})
	w.must(err)
	w.must(w.SeenAgent(writer.Agent))
	before := w.agents()[0]
	same := func(when string) {
		t.Helper()
		w.now = w.now.Add(time.Hour)
		for _, a := range w.agents() {
			if a.ID == writer.Agent && fmt.Sprintf("%+v", a) != fmt.Sprintf("%+v", before) {
				t.Errorf("%s, the owner is shown %+v", when, a)
			}
		}
	}

	if k, err := w.calls(readKey, AgentHeader, writer.Agent); err != nil || !k.Unregistered() || k.Agent != "" || k.Sees() {
		t.Errorf("the read key with its id is %+v, %v", k, err)
	}
	same("after a call with its id")
	if k, err := w.calls(readKey, sessionHeader, "its session"); err != nil || !k.Unregistered() {
		t.Errorf("the read key in its session is %+v, %v", k, err)
	}
	same("after a call in its session")
	reader, err := w.register(reads, `["mail"]`) // the same name and place
	w.must(err)
	if reader.Agent == writer.Agent || reader.Changes() || reader.MayChange("mail") {
		t.Errorf("under its name the read key is %+v", reader)
	}
	same("after somebody registered under its name")
	if all := w.agents(); len(all) != 2 || !slices.ContainsFunc(all, func(a Agent) bool { return a.ID == reader.Agent && a.Access == Read && a.New }) {
		t.Errorf("the owner is shown %+v", all)
	}
	_, _, err = w.NewAgentKey(Read, true, "Owner")
	w.must(err)
	_, err = w.calls(readKey, AgentHeader, writer.Agent)
	w.is(err, ErrNoKey)
	same("after a read key that has stopped came with its id")
	if k, err := w.calls(writeKey, AgentHeader, writer.Agent); err != nil || !slices.Equal(k.Apps, []string{"shop"}) || !k.MayChange("shop") || k.MayChange("mail") {
		t.Errorf("then it is %+v, %v", k, err)
	}
	// Nor does the write key get what somebody registered with the read key.
	if k, err := w.calls(writeKey, AgentHeader, reader.Agent); err != nil || !k.Unregistered() || k.MayChange("mail") {
		t.Errorf("the write key with the reader's id is %+v, %v", k, err)
	}
}

// The settings of an agent have the id from its first key beside the key. When the
// owner gives it the other one, or takes it off the list, that id is of no use, and
// it can't always change it by itself.
func TestAnAgentWithTheIDOfAnotherKeyIsKnownByItsSession(t *testing.T) {
	w := open(t, nil)
	for _, id := range []string{"shop", "mail"} {
		w.must(add(w, id, strings.ToUpper(id)))
	}
	writes, writeKey, err := w.AgentKey(Write, "Owner")
	w.must(err)
	reads, readKey, err := w.AgentKey(Read, "Owner")
	w.must(err)
	in := func(k Key, session, name, app string) Key {
		w.Helper()
		k, err := w.Register(k, session, Registration{Apps: AppList{{ID: app}}, Agent: name, RunsIn: "Terminal"})
		w.must(err)
		return k
	}
	reader := in(reads, "first", "builder", "shop")
	if k, err := w.calls(writeKey, AgentHeader, reader.Agent, sessionHeader, "second"); err != nil || !k.Unregistered() || !strings.Contains(w.Says(k), "The Agent-Id you send is not one of this key's") {
		t.Errorf("before it has registered with the write key it is %+v, %v", k, err)
	}
	if k, err := w.calls(writeKey); err != nil || strings.Contains(w.Says(k), AgentHeader) {
		t.Errorf("one that sends no id is told %q, %v", w.Says(k), err)
	}
	writer := in(writes, "second", "builder", "shop")
	for what, id := range map[string]string{"the id from the read key": reader.Agent, "an id nobody knows": "agent_gone", "its own": writer.Agent, "none": ""} {
		if k, err := w.calls(writeKey, AgentHeader, id, sessionHeader, "second"); err != nil || k.Agent != writer.Agent || !k.MayChange("shop") || k.MayChange("mail") {
			t.Errorf("with %s it is %+v, %v", what, k, err)
		}
	}

	// A session opens no more than the key it comes with, whatever id is beside it.
	for _, id := range []string{"", "agent_gone", writer.Agent} {
		if k, err := w.calls(readKey, AgentHeader, id, sessionHeader, "second"); err != nil || !k.Unregistered() || k.Sees() {
			t.Errorf("the read key in the session of the one that writes, with %q, is %+v, %v", id, k, err)
		}
		if k, err := w.calls(writeKey, AgentHeader, id, sessionHeader, "first"); err != nil || (k.Agent != "") != (id == writer.Agent) {
			t.Errorf("the write key in the session of the one that reads, with %q, is %+v, %v", id, k, err)
		}
	}
	if k, err := w.calls(readKey, AgentHeader, reader.Agent, sessionHeader, "second"); err != nil || k.Agent != reader.Agent || k.Changes() {
		t.Errorf("the read key with its own id there is %+v, %v", k, err)
	}

	// The id in the header comes first, as long as it is good for something.
	other := in(writes, "third", "poster", "mail")
	if k, err := w.calls(writeKey, AgentHeader, writer.Agent, sessionHeader, "third"); err != nil || k.Agent != writer.Agent {
		t.Errorf("with its id in the session of another it is %+v, %v", k, err)
	}
	w.must(w.RemoveProject("shop"))
	if k, err := w.calls(writeKey, AgentHeader, writer.Agent, sessionHeader, "third"); err != nil || k.Agent != other.Agent {
		t.Errorf("when it has no app left it is %+v, %v", k, err)
	}

	// One call with a key that has stopped is one try, of the one it was.
	_, _, err = w.NewAgentKey(Write, true, "Owner")
	w.must(err)
	_, err = w.calls(writeKey, AgentHeader, reader.Agent, sessionHeader, "third")
	w.is(err, ErrNoKey)
	for _, a := range w.agents() {
		if want := map[string]int{other.Agent: 1}[a.ID]; a.Tried != want {
			t.Errorf("%s %s tried %d times, want %d", a.Access, a.Name, a.Tried, want)
		}
	}
}

// Between those with one key nothing is certain, so the owner is shown what changes.
func TestAnAgentThatGetsMoreIsNew(t *testing.T) {
	w := open(t, nil)
	for _, id := range []string{"shop", "mail"} {
		w.must(add(w, id, strings.ToUpper(id)))
	}
	reads, _, err := w.AgentKey(Read, "Owner")
	w.must(err)
	writes, _, err := w.AgentKey(Write, "Owner")
	w.must(err)
	for _, step := range []struct {
		what, apps string
		k          Key
		isNew      bool
	}{
		{"at first", `["shop"]`, reads, true},
		{"the same again", `["shop"]`, reads, false},
		{"with the write key", `["shop"]`, writes, true},
		{"with that again", `["shop"]`, writes, false},
		{"for one more", `["mail","shop"]`, writes, true},
		{"for one less", `["mail"]`, writes, false},
		{"for another in its place", `["shop"]`, writes, true},
		{"with the read key again", `["shop"]`, reads, false},
	} {
		k, err := w.register(step.k, step.apps)
		w.must(err)
		// It stays so until the owner has seen it, whatever comes after.
		for range 2 {
			a, err := w.agent(w.db, k.Agent)
			w.must(err)
			if a.New != step.isNew {
				t.Errorf("%s: new is %t", step.what, a.New)
			}
			_, err = w.register(step.k, step.apps)
			w.must(err)
		}
		w.must(w.SeenAgent(k.Agent))
	}
}

func TestANewKeyForAllAgents(t *testing.T) {
	for _, now := range []bool{false, true} {
		t.Run(fmt.Sprintf("the old one stops now=%t", now), func(t *testing.T) {
			w := open(t, nil)
			w.must(add(w, "shop", "Shop"))
			old, before, err := w.AgentKey(Read, "Owner")
			w.must(err)
			_, write, err := w.AgentKey(Write, "Owner")
			w.must(err)
			agent, err := w.register(old, `["shop"]`)
			w.must(err)
			w.now = w.now.Add(time.Hour)
			fresh, after, err := w.NewAgentKey(Read, now, "Owner")
			w.must(err)
			if _, raw, err := w.AgentKey(Read, "Owner"); err != nil || raw != after || after == before {
				t.Errorf("the owner copies the old one, %v", err)
			}
			_, err = w.Who(write)
			w.must(err)

			if !now {
				k, err := w.calls(before, AgentHeader, agent.Agent)
				w.must(err)
				if says := w.Says(k); !strings.Contains(says, "for Shop.") || !strings.Contains(says, "The owner made a new key on Mar 4") || !strings.Contains(says, "never in the chat") {
					t.Errorf("it is told %s", says)
				}
				w.is(w.ForgetAgent(agent.Agent), ErrStillThere)
				w.now = w.now.Add(changeOver)
			}
			for range 2 {
				_, err = w.calls(before, AgentHeader, agent.Agent)
				w.is(err, ErrNoKey)
			}
			if !strings.Contains(Refusal(err), "The owner replaced this key on Mar 4") {
				t.Errorf("it is refused with %v", err)
			}
			if a := w.agents()[0]; a.Tried != 2 || a.TriedAt == nil || a.Key != old.ID {
				t.Errorf("the owner is shown %+v", a)
			}
			stopped := w.now
			w.now = w.now.Add(-48 * time.Hour) // a clock that is put back
			_, err = w.Who(before)
			w.is(err, ErrNoKey)

			w.now = stopped
			k, err := w.calls(after, AgentHeader, agent.Agent)
			w.must(err)
			if a := w.agents()[0]; k.Agent != agent.Agent || strings.Contains(w.Says(k), "new key") || a.Tried != 0 || a.TriedAt != nil || a.Key != fresh.ID || !a.KeySince.Equal(w.now) {
				t.Errorf("with the new key it is %+v", a)
			}
			w.now = w.now.Add(remembered)
			if _, err := w.Who(before); err != ErrNoKey {
				t.Errorf("after 90 days: %v", err)
			}
		})
	}
}

func TestAgentKeyIDsAfterTwoImmediateReplacements(t *testing.T) {
	w := open(t, nil)
	w.must(add(w, "shop", "Shop"))
	_, owner, err := w.MakeOwnerKey("Desktop", "Owner")
	w.must(err)
	first, raw, err := w.AgentKey(Read, "Owner")
	w.must(err)
	register := func(name string) string {
		k, err := w.Register(first, "", Registration{Apps: AppList{{ID: "shop"}}, Agent: name, RunsIn: "terminal"})
		w.must(err)
		return k.Agent
	}
	left, moved := register("left"), register("moved")
	w.now = w.now.Add(time.Hour)
	second, next, err := w.NewAgentKey(Read, true, "Owner")
	w.must(err)
	_, err = w.calls(next, AgentHeader, moved)
	w.must(err)

	mux := http.NewServeMux()
	w.Handle(mux)
	check := func(tries int) {
		t.Helper()
		w.now = w.now.Add(time.Minute)
		_, err := w.calls(raw, AgentHeader, left)
		w.is(err, ErrNoKey)
		r := httptest.NewRequest("GET", "/v1/agents", nil)
		r.Header.Set("Authorization", "Bearer "+owner)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, r)
		var rows []struct {
			ID, Key string
			Tried   int
		}
		w.must(json.Unmarshal(rec.Body.Bytes(), &rows))
		if len(rows) != 2 || rows[0].ID != moved || rows[0].Key != second.ID || rows[1].ID != left || rows[1].Key != first.ID || rows[1].Tried != tries {
			t.Fatalf("unexpected key assignments: %+v", rows)
		}
	}
	check(1)
	_, _, err = w.NewAgentKey(Read, true, "Owner")
	w.must(err)
	check(2)
}

// Without the file there is nothing to copy. Whoever has the key goes on for a day.
func TestTheFileWithTheKeysMayBeLost(t *testing.T) {
	for what, spoil := range map[string]func(string) error{
		"gone": os.Remove, "cut off": func(name string) error { return os.WriteFile(name, []byte(`{"read":"nt`), 0o600) },
	} {
		w := open(t, nil)
		_, before, err := w.AgentKey(Read, "Owner")
		w.must(err)
		w.must(spoil(w.cfg.KeyFile))
		_, after, err := w.AgentKey(Read, "Owner")
		w.must(err)
		if before == after {
			t.Errorf("%s: it can't be the same", what)
		}
		_, err = w.Who(before)
		w.must(err)
		w.now = w.now.Add(changeOver)
		_, err = w.Who(before)
		w.is(err, ErrNoKey)
	}
	w := open(t, func(c *Config) { c.KeyFile = filepath.Join(c.KeyFile, "\x00") })
	if _, _, err := w.AgentKey(Read, "Owner"); err == nil {
		t.Error("a key nobody could keep was given out")
	}
	if keys, err := w.Keys(); err != nil || len(keys) != 0 {
		t.Errorf("and left %+v, %v", keys, err)
	}
}

func TestAnAgentThatIsGoneCanBeTakenOffTheList(t *testing.T) {
	w := open(t, nil)
	w.must(add(w, "shop", "Shop"))
	k, raw, err := w.AgentKey(Read, "Owner")
	w.must(err)
	a, err := w.register(k, `["shop"]`)
	w.must(err)
	w.now = w.now.Add(idle - time.Second)
	w.is(w.ForgetAgent(a.Agent), ErrStillThere)
	w.now = w.now.Add(time.Second)
	w.must(w.ForgetAgent(a.Agent))
	w.is(w.ForgetAgent(a.Agent), ErrNotFound)
	if k, err := w.calls(raw, AgentHeader, a.Agent); err != nil || !k.Unregistered() || len(w.agents()) != 0 {
		t.Errorf("it comes back as %+v, %v", k, err)
	}
	a, err = w.register(k, `["shop"]`)
	w.must(err)
	_, _, err = w.NewAgentKey(Read, true, "Owner")
	w.must(err)
	w.must(w.ForgetAgent(a.Agent)) // left behind
}

// One app must not come up twice, whatever the agents call it.
func TestTheSameAppIsNotAddedTwice(t *testing.T) {
	w := open(t, nil)
	w.must(add(w, "hbs", "Harbour Book Shop"))
	w.must(add(w, "clash", "Something else"))
	shared, _, err := w.AgentKey(Write, "Owner")
	w.must(err)
	last := ""
	for _, c := range []struct{ apps, want string }{
		{`["hbs"]`, "hbs"},
		{`[{"name":"harbour book  shop"}]`, "hbs"},
		{`[{"name":"HBS"}]`, "hbs"},
		{`[{"name":"Harbour Book Shop","repo":"mira/harbour-book-shop"}]`, "hbs"}, // now it is known
		{`[{"name":"The shelf","repo":"git@github.com:mira/Harbour-Book-Shop.git"}]`, "hbs"},
		{`[{"name":"Recipe Book","repo":"example/recipe-book"}]`, "recipe-book"},
		{`[{"name":"Recipes","repo":"https://www.github.com/example/recipe-book/"}]`, "recipe-book"},
		{`[{"name":"recipe book"}]`, "recipe-book"},
		{`[{"name":"HBS","repo":"somebody/hbs"}]`, "hbs-2"},
		{`[{"name":"Café Zürich!","repo":"https://git.example.com/a/b/c"}]`, "cafe-zurich"},
		{`[{"name":"Магазин"}]`, "app-"},
		{`[{"name":"магазин"}]`, "app-"},
	} {
		k, err := w.register(shared, c.apps)
		if err != nil || len(k.Apps) != 1 || k.Apps[0] != c.want && (c.want != "app-" || !strings.HasPrefix(k.Apps[0], "app-")) {
			t.Errorf("%s: got %v, %v, want %s", c.apps, k.Apps, err, c.want)
			continue
		}
		if c.want == "app-" && last != "" && k.Apps[0] != last {
			t.Errorf("one name in another alphabet, two ids: %s and %s", last, k.Apps[0])
		}
		if c.want == "app-" {
			last = k.Apps[0]
		}
	}
	if projects, err := w.Projects(); err != nil || len(projects) != 6 {
		t.Errorf("projects %+v, %v", projects, err)
	}
}

func TestWhatIsNoRegistrationIsRefusedInWords(t *testing.T) {
	w := open(t, nil)
	w.must(add(w, "shop", "Shop"))
	k, _, err := w.AgentKey(Write, "Owner")
	w.must(err)
	good := `"agent":"x","runs_in":"y"`
	many := strings.TrimSuffix(strings.Repeat(`"shop",`, maxApps+1), ",")
	for body, want := range map[string]string{
		`{` + good + `}`:                                                                         "apps must be 1 to 20",
		`{"apps":[],` + good + `}`:                                                               "apps must be 1 to 20",
		`{"apps":[` + many + `],` + good + `}`:                                                   "apps must be 1 to 20",
		`{"apps":"shop, mail",` + good + `}`:                                                     "apps must be a list",
		`{"apps":[7],` + good + `}`:                                                              "each of apps is the id",
		`{"apps":[{"repo":"a/b"}],` + good + `}`:                                                 "each of apps is the id",
		`{"apps":["nothing-here"],` + good + `}`:                                                 `no app with the id "nothing-here"`,
		`{"apps":[{"name":"A","repo":"https://x:pw@h/a"}],` + good + `}`:                         "repo must be a repository",
		`{"apps":[{"name":"` + strings.Repeat("x", 61) + `"}],` + good + `}`:                     "an app's name must be 1 to 60",
		`{"apps":[{"name":"Sh\u043ep","repo":"a/b"},{"name":"Shop","repo":"c/d"}],` + good + `}`: "already a project called Shop",
		`{"apps":["shop"],"runs_in":"y"}`:                                                        "agent must be 1 to 60",
		`{"apps":["shop"],"agent":"x"}`:                                                          "runs_in must be 1 to 60",
		`{"apps":["shop"],"agent":"a\nb","runs_in":"y"}`:                                         "one line of plain text",
		`{"apps":["shop"],` + good + `,"purpose":"` + strings.Repeat("x", 201) + `"}`:            "purpose must be 1 to 200",
	} {
		var r Registration
		err := json.Unmarshal([]byte(body), &r)
		if err == nil {
			_, err = w.Register(k, "", r)
		}
		var input *InputError
		if !errors.As(err, &input) || !strings.Contains(err.Error(), want) || strings.Contains(err.Error(), "pw") {
			t.Errorf("%.90s: %v, want %q", body, err, want)
		}
	}
	if projects, err := w.Projects(); err != nil || len(projects) != 1 {
		t.Errorf("what was refused left %+v, %v", projects, err)
	}
	for _, access := range []string{Owner, Read, Report} {
		if _, err := w.register(Key{ID: k.ID, Access: access}, `["shop"]`); err == nil {
			t.Errorf("a %s key that is not for all agents registered", access)
		}
	}
	if agents, err := w.Agents(); err != nil || len(agents) != 0 {
		t.Errorf("what was refused left %+v, %v", agents, err)
	}
	_, err = w.register(k, `["shop"]`)
	w.must(err)
}

func TestWhichProjectSomethingNewIsFor(t *testing.T) {
	one, two, before := Key{Access: Write, Shared: true, Apps: []string{"shop"}}, Key{Access: Write, Shared: true, Apps: []string{"shop", "mail"}}, Key{Access: Write, Project: "shop", Older: true}
	for _, c := range []struct {
		k              Key
		named, project string
		fine           bool
	}{
		{one, "", "shop", true}, {one, "shop", "shop", true}, {one, "mail", "", false}, {two, "", "", false}, {two, "mail", "mail", true},
		{before, "", "shop", true}, {before, "mail", "", false}, {Key{Access: Owner}, "", "", true}, {Key{Access: Owner}, "mail", "mail", true},
	} {
		if project, err := c.k.ProjectFor(c.named); project != c.project || (err == nil) != c.fine {
			t.Errorf("%+v, %q: got %q, %v", c.k, c.named, project, err)
		}
	}
}

// The tables as v0.3.0 made them, with a project and a key in them.
const before = `
DROP TABLE access_projects; DROP TABLE access_keys; DROP TABLE access_agents; DROP TABLE access_agent_apps; DROP TABLE access_sessions;
CREATE TABLE access_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, added_at TEXT NOT NULL);
CREATE TABLE access_keys (id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, access TEXT NOT NULL CHECK (access IN ('read', 'write', 'owner', 'report')),
	project TEXT NOT NULL, holder TEXT NOT NULL, subject TEXT NOT NULL, made_by TEXT NOT NULL, made_at TEXT NOT NULL, last_used_at TEXT, stopped_at TEXT);
INSERT INTO access_projects VALUES ('shop', 'Shop', '2026-03-01T09:41:00.000000000Z');`

func TestKeysFromBeforeGoOnWorking(t *testing.T) {
	name := filepath.Join(t.TempDir(), "app.db")
	w := openAt(t, name, 1, nil)
	_, err := w.db.Exec(before)
	w.must(err)
	_, err = w.db.Exec(`INSERT INTO access_keys VALUES ('key_1', ?, 'write', 'shop', 'Claude', '', 'Owner', '2026-03-01T09:41:00.000000000Z', NULL, NULL)`, digest("old"))
	w.must(err)
	for range 2 { // at every start
		w = openAt(t, name, 1, nil)
		k, err := w.calls("old")
		w.must(err)
		if k.Unregistered() || k.Shared || !k.Older || k.Holder != "Claude" || !k.MayChange("shop") || k.MayChange("mail") {
			t.Errorf("from before: %+v", k)
		}
	}
	// An older version that takes over again lets the new write key change nothing
	// that is anybody's.
	k, _, err := w.AgentKey(Write, "Owner")
	w.must(err)
	var project string
	w.must(w.db.QueryRow(`SELECT project FROM access_keys WHERE id = ?`, k.ID).Scan(&project))
	if ValidID(project) || project == "" {
		t.Errorf("an older version takes it for a key of %q", project)
	}
	w.must(w.RemoveProject("shop"))
	_, err = w.Who("old")
	w.is(err, ErrNoKey)
}
