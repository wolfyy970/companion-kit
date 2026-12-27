package access

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

const (
	// AgentHeader has the id that registering gave an agent. It stands in the
	// settings of its connection, beside the key, so that every call has it.
	AgentHeader = "Agent-Id"
	// sessionHeader is MCP's own. It does for an agent that can't set another, or
	// still sends the id it had with another key.
	sessionHeader = "Mcp-Session-Id"

	maxApps     = 20
	longName    = 60
	longPurpose = 200
	longRepo    = 200

	idle = 30 * 24 * time.Hour // after which an agent can be taken off the list
)

// Registration is what an agent says about itself before anything else. Nobody
// proves it: it helps the owner to see who is there.
type Registration struct {
	Apps    AppList `json:"apps"`    // what it works on
	Agent   string  `json:"agent"`   // its own name, as the owner knows it
	RunsIn  string  `json:"runs_in"` // the program, and the room or machine
	Purpose string  `json:"purpose"` // what it needs the access for. May be empty
}

// Agent is one that has registered.
type Agent struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	RunsIn  string   `json:"runs_in"`
	Purpose string   `json:"purpose,omitempty"`
	Apps    []string `json:"apps"`   // the ids of the projects it works on
	Access  string   `json:"access"` // of the key it registered with. With the other one it is another agent
	// Key is the id of the last key used successfully. A stopped key only updates Tried and TriedAt.
	Key          string    `json:"key"`
	KeySince     time.Time `json:"key_since"`
	RegisteredAt time.Time `json:"registered_at"`
	LastUsedAt   time.Time `json:"last_used_at"`
	New          bool      `json:"new,omitempty"` // the owner has not seen it yet, or not with all of its apps
	// Tried is how often it came back with a key that has stopped, since the last
	// time it had one that works, and TriedAt when it last did.
	Tried   int        `json:"tried,omitempty"`
	TriedAt *time.Time `json:"tried_at,omitempty"`
}

// AppRef is an app that is here, by its id, or one that may be new.
type AppRef struct {
	ID         string
	Name, Repo string
}

// AppList is a list of them, as they are sent: "shop", or {"name", "repo"}.
type AppList []AppRef

const appsExample = `["shop", {"name": "Recipe Book", "repo": "example/recipe-book"}]`

func (l *AppList) UnmarshalJSON(raw []byte) error {
	var each []json.RawMessage
	if json.Unmarshal(raw, &each) != nil {
		return refuse("apps must be a list, such as %s", appsExample)
	}
	*l = nil
	for _, one := range each {
		var a AppRef
		if json.Unmarshal(one, &a.ID) != nil || bytes.Equal(bytes.TrimSpace(one), []byte("null")) {
			var fresh struct{ Name, Repo string }
			if json.Unmarshal(one, &fresh) != nil || fresh.Name == "" {
				return refuse("each of apps is the id of one that is here, or a new one with its name, such as %s", appsExample)
			}
			a = AppRef{Name: fresh.Name, Repo: fresh.Repo}
		}
		*l = append(*l, a)
	}
	return nil
}

// Unregistered reports whether a key is that of all agents, and the one that
// calls has not said who it is. It can then only see what the key is, and
// register.
func (k Key) Unregistered() bool { return k.Shared && len(k.Apps) == 0 }

// MayChange is the one place that says whether a key may change what belongs to
// a project. Empty is what belongs to the owner.
func (k Key) MayChange(project string) bool {
	return k.Access == Owner || k.Changes() && project != "" && slices.Contains(k.projects(), project)
}

// ProjectFor is the project that something new is for. named is what the caller
// says, and may be empty when it has only one.
func (k Key) ProjectFor(named string) (string, error) {
	own := k.projects()
	switch {
	case named == "" && len(own) == 1:
		return own[0], nil
	case named == "" && k.Access == Owner:
		return "", nil
	case named == "":
		return "", refuse("say which app it is for. You are registered for %s", strings.Join(own, ", "))
	case !k.MayChange(named):
		return "", refuse("you are not registered for %s, only for %s", named, strings.Join(own, ", "))
	}
	return named, nil
}

// projects are those a key is for: the one of a key from before, or those the
// agent that calls has registered for.
func (k Key) projects() []string {
	if k.Project != "" {
		return []string{k.Project}
	}
	return k.Apps
}

// Caller says what whoever sent a request may do, or ErrNoKey. With the key of
// all agents it is the agent that has registered, as the request says.
func (s *Store) Caller(r *http.Request) (Key, error) {
	if c, ok := r.Context().Value(callerKey{}).(caller); ok {
		return c.key, c.err
	}
	return s.caller(r)
}

// Called is Caller, and the request with the answer in it, so that whoever is
// handed that and asks again doesn't make it two calls.
func (s *Store) Called(r *http.Request) (*http.Request, Key, error) {
	k, err := s.Caller(r)
	return r.WithContext(context.WithValue(r.Context(), callerKey{}, caller{k, err})), k, err
}

type callerKey struct{}

type caller struct {
	key Key
	err error
}

func (s *Store) caller(r *http.Request) (Key, error) {
	raw, ok := Bearer(r)
	if !ok {
		return Key{}, ErrNoKey
	}
	k, err := s.Who(raw)
	var stopped *stoppedError
	if errors.As(err, &stopped) {
		if a, found, err := s.calling(r, stopped.access); err == nil && found {
			// Only for the owner to see.
			_, _ = s.db.Exec(`UPDATE access_agents SET tried = tried + 1, tried_at = ? WHERE id = ?`, stamp(s.cfg.Now()), a.ID)
		}
	}
	if err != nil || !k.Shared {
		return k, err
	}
	a, found, err := s.calling(r, k.Access)
	if err != nil {
		return Key{}, err
	}
	if !found { // it registers, or does so again
		k.strayID = r.Header.Get(AgentHeader) != ""
		return k, nil
	}
	if now := s.cfg.Now(); a.Key != k.ID || now.Sub(a.LastUsedAt) >= time.Minute {
		if err := s.used(s.db, a, k, now); err != nil {
			return Key{}, err
		}
	}
	return k.as(a), nil
}

// calling finds the agent a request is from: the one its header names, or else the
// one that registered in its session. The settings of an agent that was given the
// other key still have the id from the first, and one that was taken off the list
// has an id nobody knows. Then the session knows better, where there is one. It
// does too when the header's has no app left, and so has to register again.
//
// Neither is a secret, so each counts only for an agent with the same access: what
// one key registered is nothing the other has.
func (s *Store) calling(r *http.Request, access string) (a Agent, found bool, err error) {
	var bySession string
	if session := r.Header.Get(sessionHeader); session != "" {
		err := s.db.QueryRow(`SELECT agent FROM access_sessions WHERE id = ?`, digest(session)).Scan(&bySession)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return Agent{}, false, err
		}
	}
	for _, id := range []string{r.Header.Get(AgentHeader), bySession} {
		if id == "" || found && id == a.ID {
			continue
		}
		one, err := s.agent(s.db, id)
		if errors.Is(err, ErrNotFound) || err == nil && one.Access != access {
			continue
		}
		if err != nil {
			return Agent{}, false, err
		}
		if len(one.Apps) > 0 {
			return one, true, nil
		}
		if !found {
			a, found = one, true
		}
	}
	return a, found, nil
}

// as is the key of all agents in the hands of one.
func (k Key) as(a Agent) Key {
	k.Agent, k.Holder, k.RunsIn, k.Apps = a.ID, a.Name, a.RunsIn, a.Apps
	return k
}

type execer interface {
	Exec(query string, args ...any) (sql.Result, error)
}

// used notes that an agent used a key, and since when it has that one.
func (s *Store) used(db execer, a Agent, k Key, now time.Time) error {
	since := a.KeySince
	if a.Key != k.ID {
		since = now
	}
	_, err := db.Exec(`UPDATE access_agents SET last_used_at = ?, key_id = ?, key_since = ?, tried = 0, tried_at = NULL WHERE id = ?`,
		stamp(now), k.ID, stamp(since), a.ID)
	return err
}

// Register writes down who calls with the key of all agents. The same name in the
// same place, with the same access, is the same agent, so it is safe to do again,
// and puts its apps right. session is the MCP session it came in, if there is one.
//
// Everybody can say any name, and all agents with the same access have one key. So
// nothing tells two of those apart, and either can put the other's apps right. What
// is certain is the access: whoever has the read key can't touch the row of
// one with the write key. And an agent that has more than the owner saw is new.
func (s *Store) Register(by Key, session string, r Registration) (k Key, err error) {
	if !by.Shared {
		return Key{}, refuse("this key is not the one for all agents. It works as it is, and there is nothing to register")
	}
	if r.Agent, err = checkLine("agent", r.Agent, longName); err != nil {
		return Key{}, err
	}
	if r.RunsIn, err = checkLine("runs_in", r.RunsIn, longName); err != nil {
		return Key{}, err
	}
	if strings.TrimSpace(r.Purpose) == "" {
		r.Purpose = ""
	} else if r.Purpose, err = checkLine("purpose", r.Purpose, longPurpose); err != nil {
		return Key{}, err
	}
	older, err := s.older()
	if err != nil {
		return Key{}, err
	}
	err = s.tx(func(tx *sql.Tx) error {
		if err := s.stillWorks(tx, Key{ID: by.ID, Access: by.Access, Shared: true}); err != nil {
			return err
		}
		apps, err := s.apps(tx, by, r.Apps, older)
		if err != nil {
			return err
		}
		now := s.cfg.Now()
		var id string
		err = tx.QueryRow(`SELECT id FROM access_agents WHERE LOWER(name) = LOWER(?) AND LOWER(runs_in) = LOWER(?) AND access = ?`, r.Agent, r.RunsIn, by.Access).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			id = "agent_" + random(12)
			_, err = tx.Exec(`INSERT INTO access_agents (id, name, runs_in, purpose, access, key_id, key_since, registered_at, last_used_at)
				VALUES (?, ?, ?, '', ?, '', ?, ?, ?)`, id, r.Agent, r.RunsIn, by.Access, stamp(now), stamp(now), stamp(now))
		}
		if err != nil {
			return err
		}
		had, err := s.agent(tx, id)
		if err != nil {
			return err
		}
		more := slices.ContainsFunc(apps, func(app string) bool { return !slices.Contains(had.Apps, app) })
		if _, err := tx.Exec(`UPDATE access_agents SET purpose = ?, seen_at = CASE WHEN ? THEN NULL ELSE seen_at END WHERE id = ?`, r.Purpose, more, id); err != nil {
			return err
		}
		if _, err := tx.Exec(`DELETE FROM access_agent_apps WHERE agent = ?`, id); err != nil {
			return err
		}
		for _, app := range apps {
			if _, err := tx.Exec(`INSERT INTO access_agent_apps (agent, project) VALUES (?, ?)`, id, app); err != nil {
				return err
			}
		}
		if session != "" {
			if _, err := tx.Exec(`DELETE FROM access_sessions WHERE at < ?`, stamp(now.Add(-idle))); err != nil {
				return err
			}
			if _, err := tx.Exec(`INSERT OR REPLACE INTO access_sessions (id, agent, at) VALUES (?, ?, ?)`, digest(session), id, stamp(now)); err != nil {
				return err
			}
		}
		a, err := s.agent(tx, id)
		if err != nil {
			return err
		}
		k = by.as(a)
		return s.used(tx, a, by, now)
	})
	if err != nil {
		return Key{}, err
	}
	return k, nil
}

// An older version beside this one may still register somebody for a project that is
// being removed. That doesn't count.
const selectAgents = `SELECT id, name, runs_in, purpose, access, key_id, key_since, registered_at, last_used_at, seen_at IS NULL, tried, tried_at,
	COALESCE((SELECT group_concat(project, ',' ORDER BY rowid) FROM access_agent_apps WHERE agent = access_agents.id
		AND project NOT IN (SELECT id FROM access_projects WHERE ` + beingRemoved + `)), '') FROM access_agents `

func scanAgent(row interface{ Scan(...any) error }) (Agent, error) {
	var (
		a                       Agent
		since, registered, used string
		tried                   sql.NullString
		apps                    string
	)
	if err := row.Scan(&a.ID, &a.Name, &a.RunsIn, &a.Purpose, &a.Access, &a.Key, &since, &registered, &used, &a.New, &a.Tried, &tried, &apps); err != nil {
		return Agent{}, err
	}
	a.Apps = []string{}
	if apps != "" {
		a.Apps = strings.Split(apps, ",") // no id has a comma in it
	}
	for _, t := range []struct {
		text string
		at   *time.Time
	}{{since, &a.KeySince}, {registered, &a.RegisteredAt}, {used, &a.LastUsedAt}} {
		var err error
		if *t.at, err = time.Parse(layout, t.text); err != nil {
			return Agent{}, err
		}
	}
	var err error
	a.TriedAt, err = maybe(tried)
	return a, err
}

func (s *Store) agent(q Querier, id string) (Agent, error) {
	a, err := scanAgent(q.QueryRow(selectAgents+`WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Agent{}, ErrNotFound
	}
	return a, err
}

// Agents lists everybody who has registered, whoever was there last first.
func (s *Store) Agents() ([]Agent, error) {
	rows, err := s.db.Query(selectAgents + `ORDER BY last_used_at DESC, id`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := []Agent{}
	for rows.Next() {
		a, err := scanAgent(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// SeenAgent notes that the owner has seen an agent in the list.
func (s *Store) SeenAgent(id string) error {
	_, err := s.db.Exec(`UPDATE access_agents SET seen_at = ? WHERE id = ? AND seen_at IS NULL`, stamp(s.cfg.Now()), id)
	return err
}

// ForgetAgent takes an agent off the list that has not been there for a month, or
// was left behind by a new key. Any other has the key still, and would be back.
func (s *Store) ForgetAgent(id string) error {
	return s.tx(func(tx *sql.Tx) error {
		a, err := s.agent(tx, id)
		if err != nil {
			return err
		}
		_, err = s.liveKey(tx, a.Key)
		if err != nil && !errors.Is(err, ErrNotFound) {
			return err
		}
		if err == nil && s.cfg.Now().Sub(a.LastUsedAt) < idle {
			return ErrStillThere
		}
		for _, step := range []string{`DELETE FROM access_agent_apps WHERE agent = ?`, `DELETE FROM access_sessions WHERE agent = ?`, `DELETE FROM access_agents WHERE id = ?`} {
			if _, err := tx.Exec(step, id); err != nil {
				return err
			}
		}
		return nil
	})
}

// apps finds the projects that are meant, and adds those that are new, if by may.
// older are the app's keys from before: see addProject.
func (s *Store) apps(tx *sql.Tx, by Key, refs AppList, older []Key) (apps []string, err error) {
	if len(refs) == 0 || len(refs) > maxApps {
		return nil, refuse("apps must be 1 to %d of them, such as %s", maxApps, appsExample)
	}
	for _, ref := range refs {
		id, err := s.app(tx, by, ref, older)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(apps, id) {
			apps = append(apps, id)
		}
	}
	return apps, nil
}

// app finds the app that is meant, and adds it if it is new. One app must not
// come up twice under two names: the repository says which it is, and without
// one the id that is made from its name. A read key changes nothing: with it an
// app is found and neither added nor given the repository it is said to have.
func (s *Store) app(tx *sql.Tx, by Key, ref AppRef, older []Key) (string, error) {
	if ref.ID != "" {
		p, err := s.openProject(tx, ref.ID)
		if errors.Is(err, ErrNotFound) && by.Access != Write {
			return "", refuse("there is no app with the id %q here. GET /v1/me has those there are. With read access you can't add one: ask the owner to", ref.ID)
		}
		if errors.Is(err, ErrNotFound) {
			return "", refuse("there is no app with the id %q here. GET /v1/me has those there are. For a new one send its name, and its repository if it has one: %s", ref.ID, appsExample)
		}
		return p.ID, err
	}
	name, err := checkLine("an app's name", ref.Name, longName)
	if err != nil {
		return "", err
	}
	repo, err := repository(ref.Repo)
	if err != nil {
		return "", err
	}
	here, err := listProjects(tx)
	if err != nil {
		return "", err
	}
	// Whatever is found may be on its way out, and then nobody gets it.
	found := func(p Project) (string, error) {
		_, err := s.openProject(tx, p.ID)
		return p.ID, err
	}
	for _, p := range here {
		if repo != "" && p.Repo == repo {
			return found(p)
		}
	}
	id := idFor(name)
	for _, p := range here {
		if (p.ID != id && !alike(p.Name, name)) || repo != "" && p.Repo != "" {
			continue // two with repositories of their own are two
		}
		if repo != "" && by.Access == Write {
			if _, err := tx.Exec(`UPDATE access_projects SET repo = ? WHERE id = ?`, repo, p.ID); err != nil {
				return "", err
			}
		}
		return found(p)
	}
	if by.Access != Write {
		return "", &notAllowedError{Needs(fmt.Sprintf("%s is not one of the apps here, and adding it", name), Write,
			fmt.Sprintf("You have %s access to %s. Register for those of known_apps that you work on, by their id, and ask the owner to add this one.", strings.ToUpper(by.Access), s.cfg.App))}
	}
	free := id
	for n := 2; slices.ContainsFunc(here, func(p Project) bool { return p.ID == free }); n++ {
		free = fmt.Sprintf("%s-%d", id, n)
	}
	p, err := s.addProject(tx, Project{ID: free, Name: name, Repo: repo}, older)
	return p.ID, err
}

// idFor is a project's id by its name, the same for the same name every time.
func idFor(name string) string {
	var b strings.Builder
	for _, r := range norm.NFKD.String(strings.ToLower(name)) {
		switch {
		case r >= 'a' && r <= 'z' || r >= '0' && r <= '9':
			b.WriteRune(r)
		case !unicode.Is(unicode.Mn, r) && b.Len() > 0 && !strings.HasSuffix(b.String(), "-"):
			b.WriteByte('-')
		}
	}
	if id := strings.Trim(b.String(), "-"); id != "" {
		return id
	}
	sum := sha256.Sum256([]byte(strings.ToLower(name))) // a name in another alphabet
	return "app-" + hex.EncodeToString(sum[:4])
}

var repoRule = regexp.MustCompile(`^[a-z0-9._~-]+(/[a-z0-9._~-]+)+$`)

// repository writes a repository one way, however it was sent: owner/name on
// GitHub, and with the host in front anywhere else.
func repository(text string) (string, error) {
	r := strings.ToLower(strings.TrimSpace(text))
	if r == "" {
		return "", nil
	}
	if ssh, ok := strings.CutPrefix(r, "git@"); ok {
		r = strings.Replace(ssh, ":", "/", 1)
	}
	for _, scheme := range []string{"https://", "http://", "ssh://git@", "git://"} {
		r = strings.TrimPrefix(r, scheme)
	}
	r = strings.TrimPrefix(strings.TrimPrefix(r, "www."), "github.com/")
	r = strings.TrimSuffix(strings.TrimSuffix(r, "/"), ".git")
	if len(r) > longRepo || !repoRule.MatchString(r) {
		// What was sent may have a password in it, so it isn't repeated.
		return "", refuse("repo must be a repository, such as example/recipe-book")
	}
	return r, nil
}
