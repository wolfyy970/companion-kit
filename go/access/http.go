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
	mux.HandleFunc("POST /v1/connect", s.connect)
	mux.HandleFunc("POST /v1/connect/key", s.connectKey)

	mux.HandleFunc("GET /v1/connect", s.as(Read, func(w http.ResponseWriter, r *http.Request, _ Key) {
		reply(w, http.StatusOK, map[string]any{
			"address": s.Address(r),
			"can":     map[string]string{Read: s.cfg.Can.Read, Write: s.cfg.Can.Write},
		})
	}))
	mux.HandleFunc("GET /v1/me", s.as(anyAccess, func(w http.ResponseWriter, _ *http.Request, k Key) {
		k, err := s.placed(k)
		if err != nil {
			answer(w, 0, nil, err)
			return
		}
		reply(w, http.StatusOK, map[string]any{
			"says": s.Says(k), "id": k.ID, "access": k.Access, "project": k.Project, "holder": k.Holder, "subject": k.Subject,
		})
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

	mux.HandleFunc("GET /v1/requests", s.as(Owner, func(w http.ResponseWriter, _ *http.Request, _ Key) {
		out, err := s.Waiting()
		answer(w, http.StatusOK, out, err)
	}))
	mux.HandleFunc("POST /v1/requests/{id}", s.as(Owner, func(w http.ResponseWriter, r *http.Request, k Key) {
		var body struct {
			Allow  *bool  `json:"allow"`
			Access string `json:"access"`
		}
		if !read(w, r, &body) {
			return
		}
		if body.Allow == nil {
			fail(w, http.StatusBadRequest, "allow must be true or false")
			return
		}
		_, err := s.answer(k, withID(r.PathValue("id")), *body.Allow, body.Access)
		answer(w, http.StatusOK, done, err)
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
		var body struct{ Access, Project, Holder string }
		if !read(w, r, &body) {
			return
		}
		key, raw, err := s.makeKey(k, body.Access, body.Project, body.Holder)
		answer(w, http.StatusCreated, made{key, raw}, err)
	}))
	mux.HandleFunc("POST /v1/keys/{id}/replace", s.as(Owner, func(w http.ResponseWriter, r *http.Request, k Key) {
		key, raw, err := s.replaceKey(k, r.PathValue("id"))
		answer(w, http.StatusCreated, made{key, raw}, err)
	}))
	mux.HandleFunc("DELETE /v1/keys/{id}", s.as(Owner, func(w http.ResponseWriter, r *http.Request, _ Key) {
		answer(w, http.StatusOK, done, s.RemoveKey(r.PathValue("id")))
	}))
}

var done = map[string]bool{"ok": true}

const anyAccess = "" // what a call needs that every key may make

// as runs a call for a key that may make it: every key, one that sees, or the
// owner's.
func (s *Store) as(needs string, next func(http.ResponseWriter, *http.Request, Key)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		raw, ok := Bearer(r)
		if !ok {
			answer(w, 0, nil, ErrNoKey)
			return
		}
		k, err := s.Who(raw)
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

// connect takes a request for a key from somebody who has none.
func (s *Store) connect(w http.ResponseWriter, r *http.Request) {
	if !s.mayAsk(w, r) {
		return
	}
	var a Ask
	if !read(w, r, &a) {
		s.tries.add(s.origin(r).Asker, s.cfg.Now())
		return
	}
	a.From = s.origin(r)
	secret, req, err := s.Ask(a)
	if err != nil && !errors.Is(err, ErrTooMany) && !errors.Is(err, ErrRemoving) { // these are no guesses
		s.tries.add(s.origin(r).Asker, s.cfg.Now())
	}
	answer(w, http.StatusOK, map[string]any{
		"request": secret, "phrase": req.Phrase,
		"expires_in": int(requestLife.Seconds()), "interval": int(pollEvery.Seconds()),
	}, err)
}

// connectKey hands over the key once the owner has allowed it.
func (s *Store) connectKey(w http.ResponseWriter, r *http.Request) {
	if !s.mayAsk(w, r) {
		return
	}
	var body struct {
		Request string `json:"request"`
	}
	if !read(w, r, &body) {
		s.tries.add(s.origin(r).Asker, s.cfg.Now())
		return
	}
	k, raw, err := s.Collect(body.Request)
	switch {
	case errors.Is(err, ErrNoKey):
		s.tries.add(s.origin(r).Asker, s.cfg.Now())
		fail(w, http.StatusBadRequest, ErrExpired.Error())
	case err != nil:
		answer(w, 0, nil, err)
	case strings.Contains(r.Header.Get("Accept"), "text/plain"):
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte(raw)) // the caller has gone if this fails, and asks again
	default:
		reply(w, http.StatusOK, map[string]string{"key": raw, "access": k.Access, "project": k.Project})
	}
}

// mayAsk keeps strangers off the calls that need no key.
func (s *Store) mayAsk(w http.ResponseWriter, r *http.Request) bool {
	// Only programs ask. A browser says when a page does, and a page has no
	// key to show that it is the app's own: a site that points its own name at
	// this server looks the same, whatever names the server goes by.
	if r.Header.Get("Origin") != "" || r.Header.Get("Sec-Fetch-Site") != "" {
		fail(w, http.StatusForbidden, "a web page can't ask for a key")
		return false
	}
	if !s.cfg.ThroughProxy && proxied(r) {
		fail(w, http.StatusForbidden, "keys are only given out on the server's own network, and not through this address. An agent goes on with \"If you can't ask for a key here\" in /llms.txt")
		return false
	}
	// Only what this one address did counts, so nobody can shut out another.
	if s.tries.spent(s.origin(r).Asker, s.cfg.Now()) {
		fail(w, http.StatusTooManyRequests, "too many tries. Wait five minutes")
		return false
	}
	return true
}

// origin says where a request came from. Behind a proxy the asker is who the
// proxy says it is for, last in the list: what comes before is the caller's own
// word. Somebody who gets past the proxy can write that too, so what they say
// counts only beside others from their own network.
func (s *Store) origin(r *http.Request) Origin {
	peer, _ := parseAddr(r.RemoteAddr)
	from := Origin{Asker: peer.String(), Network: network(peer), Peer: network(peer)}
	if !s.cfg.ThroughProxy {
		return from
	}
	all := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	if asker, ok := parseAddr(strings.TrimSpace(all[len(all)-1])); ok {
		from.Asker, from.Network = asker.String()+" through "+peer.String(), network(asker)
	}
	return from
}

func parseAddr(text string) (netip.Addr, bool) {
	if host, _, err := net.SplitHostPort(text); err == nil {
		text = host
	}
	ip, err := netip.ParseAddr(text)
	return ip.Unmap(), err == nil
}

// network is the part of an address that machines side by side have in common.
func network(ip netip.Addr) string {
	bits := 24
	if ip.Is6() {
		bits = 64
	}
	p, err := ip.WithZone("").Prefix(bits)
	if err != nil {
		return ip.String()
	}
	return p.String()
}

func read(w http.ResponseWriter, r *http.Request, into any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
	if err := dec.Decode(into); err != nil {
		var big *http.MaxBytesError
		if errors.As(err, &big) {
			fail(w, http.StatusRequestEntityTooLarge, "the request is too large")
		} else {
			fail(w, http.StatusBadRequest, "send one JSON object, with text where text is expected")
		}
		return false
	}
	return true
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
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
	case errors.As(err, &input), errors.Is(err, ErrPending), errors.Is(err, ErrSlowDown), errors.Is(err, ErrRefused), errors.Is(err, ErrExpired):
		fail(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, ErrNoKey):
		fail(w, http.StatusUnauthorized, err.Error())
	case errors.Is(err, ErrNotAllowed):
		fail(w, http.StatusForbidden, err.Error())
	case errors.Is(err, ErrNotFound):
		fail(w, http.StatusNotFound, err.Error())
	case errors.Is(err, ErrExists), errors.Is(err, ErrRemoving), errors.Is(err, ErrLastOwner):
		fail(w, http.StatusConflict, err.Error())
	case errors.Is(err, ErrTooMany):
		fail(w, http.StatusTooManyRequests, err.Error())
	default:
		log.Printf("access: %v", err)
		fail(w, http.StatusInternalServerError, "something went wrong in the server. Its log says what")
	}
}
