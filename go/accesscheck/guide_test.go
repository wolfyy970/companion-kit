package accesscheck_test

import (
	"encoding/json"
	"io"
	"net/http"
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
	home  string
	env   []string
	guide string
	steps []string // the guide's commands, in order
	swap  []string // what the guide says to change in them, in pairs
}

const (
	stepSee = iota
	stepRegister
	stepUse
)

func newAgent(t *testing.T, server accesscheck.Target) *agent {
	t.Helper()
	resp, err := http.Get(server.Base + "/llms.txt")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	a := &agent{T: t, home: t.TempDir(), guide: string(raw)}
	for _, m := range regexp.MustCompile("(?s)```sh\n(.*?)```").FindAllStringSubmatch(a.guide, -1) {
		a.steps = append(a.steps, m[1])
	}
	if len(a.steps) != 3 {
		t.Fatalf("the guide has %d commands to run, want 3: see, register and use", len(a.steps))
	}
	return a
}

// run runs one step. change is more to put in place, in pairs.
func (a *agent) run(step int, change ...string) string {
	a.Helper()
	command := strings.NewReplacer(append(change, a.swap...)...).Replace(a.steps[step])
	cmd := exec.Command("sh", "-c", command)
	cmd.Env = append(append(os.Environ(), "HOME="+a.home), a.env...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		a.Fatalf("%s\n%v: %s", command, err, out)
	}
	return string(out)
}

// adds a project, as the owner.
func adds(t *testing.T, server accesscheck.Target, id, name string) {
	t.Helper()
	r, err := http.NewRequest("POST", server.Base+"/v1/projects", strings.NewReader(`{"id":"`+id+`","name":"`+name+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Authorization", "Bearer "+server.OwnerKey)
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	if _ = resp.Body.Close(); resp.StatusCode != http.StatusCreated {
		t.Fatalf("adding %s: %d", id, resp.StatusCode)
	}
}

// copies the key as the owner's app does.
func copies(t *testing.T, server accesscheck.Target, access string) string {
	t.Helper()
	r, err := http.NewRequest("POST", server.Base+"/v1/keys", strings.NewReader(`{"access":"`+access+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	r.Header.Set("Authorization", "Bearer "+server.OwnerKey)
	resp, err := http.DefaultClient.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	var made struct{ Key string }
	if err := json.NewDecoder(resp.Body).Decode(&made); err != nil || made.Key == "" {
		t.Fatalf("copying the %s key: %d, %v", access, resp.StatusCode, err)
	}
	return made.Key
}

func TestTheGuideWordForWord(t *testing.T) {
	for _, access := range []string{"read", "write"} {
		for how, form := range map[string]bool{"in the form for secrets": true, "in a file": false} {
			t.Run(access+" "+how, func(t *testing.T) {
				server := start(t, "")
				key := copies(t, server, access)
				a := newAgent(t, server)
				if form {
					example := regexp.MustCompile("(?s)```\nsecrets=(.*?)\n```").FindStringSubmatch(a.guide)
					var secrets []struct{ Env, Label, Description string }
					if example == nil || json.Unmarshal([]byte(example[1]), &secrets) != nil || len(secrets) != 1 {
						t.Fatalf("the guide's example of a form can't be used: %s", a.guide)
					}
					if s := secrets[0]; s.Env != "NOTES_KEY" || !strings.Contains(s.Description, "In Notes: Settings, Agents") {
						t.Errorf("the form asks for %+v", s)
					}
					a.env = []string{secrets[0].Env + "=" + key}
				} else {
					file := filepath.Join(a.home, ".notes", "agent.key")
					if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(file, []byte(key+"\n"), 0o600); err != nil {
						t.Fatal(err)
					}
					swap := regexp.MustCompile("Then write `(.+?)` in place of `(.+?)`").FindStringSubmatch(a.guide)
					if swap == nil {
						t.Fatalf("the guide doesn't say how to use the file: %s", a.guide)
					}
					a.swap = []string{swap[2], swap[1]}
				}

				kind := "You have " + strings.ToUpper(access) + " access to Notes"
				var me struct{ Says, Agent string }
				if out := a.run(stepSee); json.Unmarshal([]byte(out), &me) != nil || !strings.HasPrefix(me.Says, kind+", but first you have to register") {
					t.Errorf("step 2 says %s", out)
				}
				// An app that isn't there yet takes the write key, and for the read key the owner adds it.
				var fresh []string
				if access == "write" {
					example := regexp.MustCompile("`([^`]+)` in place of the id").FindStringSubmatch(a.guide)
					if example == nil {
						t.Fatalf("the guide doesn't say how to add an app: %s", a.guide)
					}
					fresh = []string{`"shop"`, example[1]}
				} else {
					adds(t, server, "shop", "Shop")
				}
				if out := a.run(stepRegister, fresh...); json.Unmarshal([]byte(out), &me) != nil || !strings.HasPrefix(me.Says, kind+", as shop-builder, for Shop. You can ") || me.Agent == "" {
					t.Fatalf("step 3 says %s", out)
				}
				id := []string{"YOUR_ID", me.Agent}

				// The commands of step 4 are for a list of the tools and for one of them.
				if out := a.run(stepUse, append(id, "TOOL", "notes_list")...); !strings.Contains(out, `"notes":[`) || strings.Contains(out, "notes_set") != (access == "write") {
					t.Errorf("step 4 with %s access: %s", access, out)
				}
				out := a.run(stepUse, append(id, "TOOL", "notes_set", `"arguments":{}`, `"arguments":{"id":"a-note","name":"N"}`)...)
				if refused := strings.Contains(out, "notes_set needs WRITE access. "+kind); refused != (access == "read") {
					t.Errorf("changing something with %s access: %s", access, out)
				}
				// An agent that connects over MCP is told before all else.
				if out := a.run(stepUse, append(id, "tools/list", "initialize", "TOOL", "notes_list")...); !strings.Contains(out, `"instructions":"`+kind+", as shop-builder") {
					t.Errorf("connecting with %s access: %s", access, out)
				}
			})
		}
	}
}
