package access

import (
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
)

const maxBody = 64 << 10

// Bearer reads the key out of a request. A key anywhere else, such as in the
// address, does not count.
func Bearer(r *http.Request) (string, bool) {
	parts := strings.Fields(r.Header.Get("Authorization"))
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return "", false
	}
	return parts[1], true
}

// Guard refuses requests that a web page on another site makes a browser send.
// trusted are more origins the app is served from, such as its public address.
func Guard(next http.Handler, trusted ...string) http.Handler {
	p := http.NewCrossOriginProtection()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if p.Check(r) != nil && !ours(r, trusted) {
			fail(w, http.StatusForbidden, "requests from other web pages are refused")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// ours reports whether the page is the app's own, reached through a proxy that
// changed the host. Another page can't set the header that says so.
func ours(r *http.Request, trusted []string) bool {
	u, err := url.Parse(r.Header.Get("Origin"))
	return err == nil && u.Host != "" && (u.Host == r.Header.Get("X-Forwarded-Host") || slices.Contains(trusted, u.Scheme+"://"+u.Host))
}

// Handle adds the calls every app answers the same way.
func (s *Store) Handle(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/connect/key", s.connectKey)
	// From when agents asked for access. An agent that still does is sent to where
	// it says how it is now, and an app that still looks finds that nobody asks.
	// Both go once no app is in use that has v0.2.0, v0.2.1 or v0.3.0 of the kit.
	// Until then it must not be an error for one to look at /v1/requests. MOVING.md
	// says which apps those are, with the other things that go when all have moved.
	mux.HandleFunc("POST /v1/connect", func(w http.ResponseWriter, _ *http.Request) {
		fail(w, http.StatusGone, "nobody can ask for a key here any more. The owner copies it for you: GET /llms.txt says how")
	})
	mux.HandleFunc("GET /v1/requests", s.as(Owner, func(w http.ResponseWriter, _ *http.Request, _ Key) {
		reply(w, http.StatusOK, []struct{}{})
	}))

	mux.HandleFunc("GET /v1/connect", s.as(Read, func(w http.ResponseWriter, r *http.Request, _ Key) {
		reply(w, http.StatusOK, map[string]any{
			"address": s.Address(r),
			"can":     map[string]string{Read: s.cfg.Can.Read, Write: s.cfg.Can.Write},
		})
	}))
	mux.HandleFunc("GET /v1/me", s.as(anyAccess, func(w http.ResponseWriter, _ *http.Request, k Key) {
		me, err := s.Me(k)
		answer(w, http.StatusOK, me, err)
	}))
	mux.HandleFunc("PUT /v1/me", s.as(anyAccess, func(w http.ResponseWriter, r *http.Request, k Key) {
		var body Registration
		if !read(w, r, &body) {
			return
		}
		k, err := s.Register(k, "", body)
		if err != nil {
			answer(w, 0, nil, err)
			return
		}
		me, err := s.Me(k)
		answer(w, http.StatusOK, me, err)
	}))
	mux.HandleFunc("GET /v1/projects", s.as(Read, func(w http.ResponseWriter, _ *http.Request, _ Key) {
		out, err := s.Projects()
		answer(w, http.StatusOK, out, err)
	}))
	mux.HandleFunc("POST /v1/projects", s.as(Owner, func(w http.ResponseWriter, r *http.Request, _ Key) {
		var body struct{ ID, Name string }
		if !read(w, r, &body) {
			return
		}
		p, err := s.AddProject(body.ID, body.Name)
		answer(w, http.StatusCreated, map[string]any{"project": p}, err)
	}))
	mux.HandleFunc("DELETE /v1/projects/{id}", s.as(Owner, func(w http.ResponseWriter, r *http.Request, _ Key) {
		answer(w, http.StatusOK, done, s.RemoveProject(r.PathValue("id")))
	}))

	mux.HandleFunc("GET /v1/agents", s.as(Owner, func(w http.ResponseWriter, _ *http.Request, _ Key) {
		out, err := s.Agents()
		answer(w, http.StatusOK, out, err)
	}))
	mux.HandleFunc("POST /v1/agents/{id}/seen", s.as(Owner, func(w http.ResponseWriter, r *http.Request, _ Key) {
		answer(w, http.StatusOK, done, s.SeenAgent(r.PathValue("id")))
	}))
	mux.HandleFunc("DELETE /v1/agents/{id}", s.as(Owner, func(w http.ResponseWriter, r *http.Request, _ Key) {
		answer(w, http.StatusOK, done, s.ForgetAgent(r.PathValue("id")))
	}))

	type made struct {
		Key
		Raw string `json:"key"`
	}
	mux.HandleFunc("GET /v1/keys", s.as(Owner, func(w http.ResponseWriter, _ *http.Request, _ Key) {
		out, err := s.Keys()
		answer(w, http.StatusOK, out, err)
	}))
	mux.HandleFunc("POST /v1/keys", s.as(Owner, func(w http.ResponseWriter, r *http.Request, k Key) {
		var body struct{ Access, Holder string }
		if !read(w, r, &body) {
			return
		}
		var out made
		var err error
		if body.Access == Owner {
			out.Key, out.Raw, err = s.makeOwnerKey(k, body.Holder)
		} else {
			out.Key, out.Raw, err = s.agentKey(k, body.Access)
		}
		answer(w, http.StatusCreated, out, err)
	}))
	mux.HandleFunc("POST /v1/keys/{id}/replace", s.as(Owner, func(w http.ResponseWriter, r *http.Request, k Key) {
		var body struct {
			ChangeOver bool `json:"change_over"`
		}
		if r.ContentLength != 0 && !read(w, r, &body) {
			return
		}
		old, err := s.keyBy(s.db, "id", r.PathValue("id"))
		var out made
		switch {
		case err != nil:
		case old.Shared:
			out.Key, out.Raw, err = s.newAgentKey(k, old.Access, !body.ChangeOver)
		default:
			out.Key, out.Raw, err = s.replaceKey(k, old.ID)
		}
		answer(w, http.StatusCreated, out, err)
	}))
	mux.HandleFunc("DELETE /v1/keys/{id}", s.as(Owner, func(w http.ResponseWriter, r *http.Request, _ Key) {
		answer(w, http.StatusOK, done, s.RemoveKey(r.PathValue("id")))
	}))
}

// Me is what a caller is told about itself. One that has not registered sees the
// apps there are too, so that it takes its own from them.
func (s *Store) Me(k Key) (map[string]any, error) {
	k, err := s.placed(k)
	if err != nil {
		return nil, err
	}
	me := map[string]any{"says": s.Says(k), "id": k.ID, "access": k.Access, "project": k.Project, "holder": k.Holder, "subject": k.Subject}
	if !k.Shared {
		return me, nil
	}
	if k.Unregistered() {
		known, err := s.Projects()
		if err != nil {
			return nil, err
		}
		me["known_apps"] = slices.DeleteFunc(known, func(p Project) bool { return p.Removing })
		missing := "Give one that isn't there by its name, and its repo if it has one."
		if k.Access == Read {
			missing = "With read access you can't add one that isn't there: ask the owner to."
		}
		me["next"] = "Register with PUT /v1/me, or with the tool register. Take your apps from known_apps, by their id. " + missing
		return me, nil
	}
	me["agent"], me["runs_in"], me["apps"] = k.Agent, k.RunsIn, k.Apps
	me["next"] = "Send the header " + AgentHeader + ": " + k.Agent + " with every call, and put it in the settings of your MCP connection beside the key, in place of any that is there, so that it is there after a restart too."
	return me, nil
}

var done = map[string]bool{"ok": true}

const anyAccess = "" // what a call needs that every key may make

// as runs a call for a key that may make it: every key, one that sees, or the
// owner's.
func (s *Store) as(needs string, next func(http.ResponseWriter, *http.Request, Key)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		k, err := s.Caller(r)
		if err == nil && (needs == Read && !k.Sees() || needs == Owner && k.Access != Owner) {
			err = s.NotAllowed(k, needs)
		}
		if err != nil {
			answer(w, 0, nil, err)
			return
		}
		next(w, r, k)
	}
}

// connectKey hands a machine the key it reports with.
func (s *Store) connectKey(w http.ResponseWriter, r *http.Request) {
	if !s.mayCollect(w, r) {
		return
	}
	var body struct {
		Request string `json:"request"`
	}
	if !read(w, r, &body) {
		s.tries.add(s.asker(r), s.cfg.Now())
		return
	}
	k, raw, err := s.Collect(body.Request)
	switch {
	case errors.Is(err, ErrNoKey):
		s.tries.add(s.asker(r), s.cfg.Now())
		fail(w, http.StatusBadRequest, ErrExpired.Error())
	case err != nil:
		answer(w, 0, nil, err)
	case strings.Contains(r.Header.Get("Accept"), "text/plain"):
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write([]byte(raw)) // the caller has gone if this fails, and asks again
	default:
		reply(w, http.StatusOK, map[string]string{"key": raw, "access": k.Access, "project": k.Project})
	}
}

// mayCollect keeps strangers off the call that needs no key.
func (s *Store) mayCollect(w http.ResponseWriter, r *http.Request) bool {
	// Only programs collect one. A browser says when a page does, and a page has no
	// key to show that it is the app's own: a site that points its own name at
	// this server looks the same, whatever names the server goes by.
	if r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" {
		fail(w, http.StatusForbidden, "a web page can't collect a key")
		return false
	}
	if !s.cfg.ThroughProxy && proxied(r) {
		fail(w, http.StatusForbidden, "keys are only given out on the server's own network. Use its local address")
		return false
	}
	// Only what this one address did counts, so nobody can shut out another.
	if s.tries.spent(s.asker(r), s.cfg.Now()) {
		fail(w, http.StatusTooManyRequests, "too many tries. Wait five minutes")
		return false
	}
	return true
}

// asker says where a request came from. Behind a proxy that is who the proxy says
// it is for, last in the list: what comes before is the caller's own word.
// Somebody who gets past the proxy can write that too, so what they say counts
// only beside others from their own address.
func (s *Store) asker(r *http.Request) string {
	peer, _ := parseAddr(r.RemoteAddr)
	if !s.cfg.ThroughProxy {
		return peer.String()
	}
	all := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	if asker, ok := parseAddr(strings.TrimSpace(all[len(all)-1])); ok {
		return asker.String() + " through " + peer.String()
	}
	return peer.String()
}

func parseAddr(text string) (netip.Addr, bool) {
	if host, _, err := net.SplitHostPort(text); err == nil {
		text = host
	}
	ip, err := netip.ParseAddr(text)
	return ip.Unmap(), err == nil
}

func read(w http.ResponseWriter, r *http.Request, into any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
	if err := dec.Decode(into); err != nil {
		var big *http.MaxBytesError
		var input *InputError
		if errors.As(err, &big) {
			fail(w, http.StatusRequestEntityTooLarge, "the request is too large")
		} else if errors.As(err, &input) {
			fail(w, http.StatusBadRequest, input.Text)
		} else {
			fail(w, http.StatusBadRequest, "send one JSON object, with text where text is expected")
		}
		return false
	}
	return true
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store") // an answer can have a key in it
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body) // the caller has gone if this fails
}

func fail(w http.ResponseWriter, status int, text string) {
	reply(w, status, map[string]string{"error": text})
}

// answer sends body, or what went wrong in words that are safe to send.
func answer(w http.ResponseWriter, status int, body any, err error) {
	var input *InputError
	switch {
	case err == nil:
		reply(w, status, body)
	case errors.As(err, &input), errors.Is(err, ErrSlowDown), errors.Is(err, ErrExpired):
		fail(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, ErrNoKey):
		fail(w, http.StatusUnauthorized, Refusal(err))
	case errors.Is(err, ErrNotAllowed):
		fail(w, http.StatusForbidden, err.Error())
	case errors.Is(err, ErrNotFound):
		fail(w, http.StatusNotFound, err.Error())
	case errors.Is(err, ErrExists), errors.Is(err, ErrRemoving), errors.Is(err, ErrLastOwner), errors.Is(err, ErrStillThere):
		fail(w, http.StatusConflict, err.Error())
	default:
		log.Printf("access: %v", err)
		fail(w, http.StatusInternalServerError, "something went wrong in the server. Its log says what")
	}
}
