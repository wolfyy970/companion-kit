package accesscheck_test

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/wolfyy970/companion-kit/go/accesscheck"
)

// agent does what the guide says, word for word: it runs the guide's own
// commands in a shell, and changes in them only what the guide says to change.
type agent struct {
	*testing.T
	server accesscheck.Target
	home   string
	env    []string
	access string // what its prompt was for
	guide  string
	steps  []string // the guide's commands, in order
}

const (
	stepAsk = iota
	stepCollect
	stepSee
	stepUse
)

// newAgent reads the guide at base, as somebody whose prompt was for access.
func newAgent(t *testing.T, server accesscheck.Target, base, access string) *agent {
	t.Helper()
	resp, err := http.Get(base + "/llms.txt")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	a := &agent{T: t, server: server, home: t.TempDir(), access: access, guide: string(raw)}
	for _, m := range regexp.MustCompile("(?s)```sh\n(.*?)```").FindAllStringSubmatch(a.guide, -1) {
		a.steps = append(a.steps, m[1])
	}
	if len(a.steps) != 4 {
		t.Fatalf("the guide has %d commands to run, want 4: ask, collect, see and use", len(a.steps))
	}
	return a
}

// run runs one step. change is more to put in place, in pairs.
func (a *agent) run(step int, change ...string) string {
	a.Helper()
	command := a.mine(a.steps[step])
	command = strings.NewReplacer(change...).Replace(command)
	cmd := exec.Command("sh", "-c", command)
	cmd.Env = append(append(os.Environ(), "HOME="+a.home), a.env...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		a.Fatalf("%s\n%v: %s", command, err, out)
	}
	return string(out)
}

// mine puts the agent's own project and access in place of the guide's.
func (a *agent) mine(text string) string {
	return strings.NewReplacer("shop", "orchard", "Shop", "Orchard", "read", a.access).Replace(text)
}

func (a *agent) keyFile() string { return filepath.Join(a.home, ".notes", "orchard-"+a.access+".key") }

func (a *agent) ask() (request, phrase string) {
	a.Helper()
	var got struct{ Request, Phrase string }
	if out := a.run(stepAsk); json.Unmarshal([]byte(out), &got) != nil || got.Request == "" || got.Phrase == "" {
		a.Fatalf("asking: %s", out)
	}
	return got.Request, got.Phrase
}

// collect runs step 3 once, and gives the status and what is in the file.
func (a *agent) collect(request string) (status, file string) {
	a.Helper()
	status = strings.TrimSpace(a.run(stepCollect, "YOUR_REQUEST", request))
	raw, err := os.ReadFile(a.keyFile())
	if err != nil {
		a.Fatal(err)
	}
	return status, string(raw)
}

// owner makes a call the owner's app would make.
func (a *agent) owner(method, path, body string) []byte {
	a.Helper()
	r, err := http.NewRequest(method, a.server.Base+path, strings.NewReader(body))
	if err != nil {
		a.Fatal(err)
	}
	r.Header.Set("Authorization", "Bearer "+a.server.OwnerKey)
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		a.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	out, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode/100 != 2 {
		a.Fatalf("%s %s: %d %s %v", method, path, resp.StatusCode, out, err)
	}
	return out
}

// answers has the owner answer the request that shows this phrase.
func (a *agent) answers(phrase, answer string) {
	a.Helper()
	var waiting []struct{ ID, Phrase, Access string }
	if err := json.Unmarshal(a.owner("GET", "/v1/requests", ""), &waiting); err != nil {
		a.Fatal(err)
	}
	for _, w := range waiting {
		if w.Phrase == phrase {
			if w.Access != a.access {
				a.Errorf("the owner is asked for %s, and the prompt was for %s", w.Access, a.access)
			}
			a.owner("POST", "/v1/requests/"+w.ID, answer)
			return
		}
	}
	a.Fatalf("the owner is not shown %q", phrase)
}

// has checks steps 4 and 5: that the agent is told which access it has, and
// that it is true. change is what the guide says to change in the commands.
func (a *agent) has(access string, change ...string) {
	a.Helper()
	line := map[string]string{
		"read":  "You have READ access to Notes, for the project Orchard. You can see everything and change nothing. Ask the owner if you need more.",
		"write": "You have WRITE access to Notes, for the project Orchard. You can see everything, and change only what belongs to your project. Ask the owner if you need more.",
	}[access]
	var me struct{ Says string }
	if out := a.run(stepSee, change...); json.Unmarshal([]byte(out), &me) != nil || me.Says != line {
		a.Errorf("step 4 says %s\nwant %s", out, line)
	}
	// The commands of step 5 are for a list of the tools and for one of them.
	if out := a.run(stepUse, append(change, "TOOL", "notes_list")...); !strings.Contains(out, `"notes":[`) || strings.Contains(out, "notes_set") != (access == "write") {
		a.Errorf("step 5 with %s access: %s", access, out)
	}
	out := a.run(stepUse, append(change, "TOOL", "notes_set", `"arguments":{}`, `"arguments":{"id":"`+a.access+`-note","name":"N"}`)...)
	if refused := strings.Contains(out, "notes_set needs WRITE access. "+line); refused != (access == "read") {
		a.Errorf("changing something with %s access: %s", access, out)
	}
	// An agent that connects over MCP is told before all else.
	if out := a.run(stepUse, append(change, "tools/list", "initialize", "TOOL", "notes_list")...); !strings.Contains(out, `"instructions":"`+line) {
		a.Errorf("connecting with %s access: %s", access, out)
	}
}

func TestTheGuideWordForWord(t *testing.T) {
	for _, c := range []struct{ name, asks, answer, gets string }{
		{"read is allowed", "read", `{"allow":true}`, "read"},
		{"write is allowed", "write", `{"allow":true}`, "write"},
		{"write is allowed as read", "write", `{"allow":true,"access":"read"}`, "read"},
		{"read is refused", "read", `{"allow":false}`, ""},
		{"write is refused", "write", `{"allow":false}`, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel() // most of it is waiting between tries to collect a key
			server := start(t, "")
			a := newAgent(t, server, server.Base, c.asks)
			request, phrase := a.ask()
			if status, why := a.collect(request); status != "400" || !strings.Contains(why, "authorization_pending") {
				t.Errorf("before the owner answers: %s %s", status, why)
			}
			a.answers(phrase, c.answer)
			server.Wait(3e9) // the guide has it wait three seconds
			status, file := a.collect(request)
			if c.gets == "" {
				if status != "400" || !strings.Contains(file, "access_denied") || !strings.Contains(a.guide, "`access_denied`: the owner said no") {
					t.Errorf("after the owner refused: %s %s", status, file)
				}
				return
			}
			if status != "200" {
				t.Fatalf("after the owner allowed it: %s %s", status, file)
			}
			if info, err := os.Stat(a.keyFile()); err != nil || info.Mode().Perm() != 0o600 {
				t.Errorf("the key's file: %v %v", info, err)
			}
			a.has(c.gets)
		})
	}
}

// Through a proxy nobody can ask. The owner makes the key and hands it over in
// one of the two ways the guide has.
func TestTheGuideWhenAskingIsOff(t *testing.T) {
	for _, access := range []string{"read", "write"} {
		for _, form := range []bool{true, false} {
			server := start(t, "")
			to, err := url.Parse(server.Base)
			if err != nil {
				t.Fatal(err)
			}
			proxy := httptest.NewServer(&httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) {
				r.SetURL(to)
				r.SetXForwarded()
				r.Out.Host = r.In.Host
			}})
			defer proxy.Close()

			a := newAgent(t, server, proxy.URL, access)
			const next = "If you can't ask for a key here"
			if out := a.run(stepAsk); !strings.Contains(out, "keys are only given out on the server's own network") || !strings.Contains(out, next) {
				t.Errorf("asking through a proxy: %s", out)
			}
			_, rest, found := strings.Cut(a.guide, "### "+next)
			if !found {
				t.Fatalf("the guide has nothing under %q", next)
			}

			a.owner("POST", "/v1/projects", `{"id":"orchard","name":"Orchard"}`)
			var made struct{ Key string }
			if err := json.Unmarshal(a.owner("POST", "/v1/keys", `{"access":"`+access+`","project":"orchard","holder":"Claude"}`), &made); err != nil {
				t.Fatal(err)
			}
			if !form {
				if !strings.Contains(a.mine(rest), "`~/.notes/orchard-"+access+".key`") {
					t.Errorf("the guide names no file to save the key in: %s", rest)
				}
				if err := os.MkdirAll(filepath.Dir(a.keyFile()), 0o700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(a.keyFile(), []byte(made.Key+"\n"), 0o600); err != nil {
					t.Fatal(err)
				}
				a.has(access)
				continue
			}
			example := regexp.MustCompile("(?s)```\nsecrets=(.*?)\n```").FindStringSubmatch(rest)
			var secrets []struct{ Env, Label, Description string }
			if example == nil || json.Unmarshal([]byte(a.mine(example[1])), &secrets) != nil || len(secrets) != 1 {
				t.Fatalf("the guide's example of a form can't be used: %s", rest)
			}
			if s := secrets[0]; s.Env != "NOTES_KEY" || s.Label != "Notes "+access+" key" ||
				s.Description != "In Notes: Settings, Access & Keys, make a key with "+access+" access for the project Orchard. Paste it here." {
				t.Errorf("the form asks for %+v", s)
			}
			a.env = []string{secrets[0].Env + "=" + made.Key}
			swap := regexp.MustCompile("with `(.+?)` in place of `(.+?)`").FindStringSubmatch(a.mine(rest))
			if swap == nil {
				t.Fatalf("the guide doesn't say how to use the variable: %s", rest)
			}
			a.has(access, swap[2], swap[1])
		}
	}
}
