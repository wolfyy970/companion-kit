package access

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAKeyIsToldWhatItIs(t *testing.T) {
	w := open(t, func(c *Config) {
		c.Can.Write = "see everything, and post and answer for your project"
	})
	_, err := w.AddProject("shop", "Shop")
	w.must(err)
	for want, k := range map[string]Key{
		"You have READ access to Notes. You can see everything and change nothing. Ask the owner if you need more.":                                           {Access: Read},
		"You have READ access to Notes, for the project Shop. You can see everything and change nothing. Ask the owner if you need more.":                     {Access: Read, Project: "shop"},
		"You have WRITE access to Notes, for the project Shop. You can see everything, and post and answer for your project. Ask the owner if you need more.": {Access: Write, Project: "shop"},
		"You have WRITE access to Notes, for the project gone. You can see everything, and post and answer for your project. Ask the owner if you need more.": {Access: Write, Project: "gone"},
		"You have OWNER access to Notes. You can see and change everything, and make and remove keys.":                                                        {Access: Owner},
		"You have REPORT access to Notes, only for backup. You can send readings about that one thing, and see nothing. Ask the owner if you need more.":      {Access: Report, Subject: "backup"},
		"You have REPORT access to Notes, with an older key. What it can do: Only sends readings for web-1. Ask the owner if you need more.":                  {Access: Report, Older: true, Can: "Only sends readings for web-1"},
		"You have WRITE access to Notes, with an older key. What it can do: Acts for you, but can't manage keys. Ask the owner if you need more.":             {Access: Write, Older: true, Can: "Acts for you, but can't manage keys."},
		"You have access to Notes, with an older key. What it can do: Works on problems. Ask the owner if you need more.":                                     {Older: true, Can: "Works on\nproblems"},
		"You have access to Notes, with an older key. What it can do: what it could before. Ask the owner if you need more.":                                  {Older: true},
	} {
		if got := w.Says(k); got != want {
			t.Errorf("got  %s\nwant %s", got, want)
		}
	}
}

func TestAnAppsWordsHaveToFitTheLine(t *testing.T) {
	for _, words := range []string{"Everything.", "see it\nall", " see it all"} {
		if _, err := Open(nil, Config{App: "Notes", Prefix: "nt", Can: Can{Read: words}}); err == nil || !strings.Contains(err.Error(), "You can") {
			t.Errorf("%q: got %v", words, err)
		}
	}
}

func TestARefusalSaysWhatItTakesAndWhatYouHave(t *testing.T) {
	w := open(t, nil)
	_, err := w.AddProject("shop", "Shop")
	w.must(err)
	mux := http.NewServeMux()
	w.Handle(mux)
	keys := map[string]string{}
	for _, access := range []string{Read, Write} {
		_, keys[access], err = w.MakeKey(access, "shop", "Claude", "Owner")
		w.must(err)
	}
	for access, raw := range keys {
		r := httptest.NewRequest("GET", "/v1/keys", nil)
		r.Header.Set("Authorization", "Bearer "+raw)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, r)
		want := `"error":"This needs OWNER access. You have ` + strings.ToUpper(access) + ` access to Notes, for the project Shop.`
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), want) {
			t.Errorf("%s: %d %s, want %s", access, rec.Code, rec.Body, want)
		}
	}
	_, err = w.AllowReport(Key{Access: Read}, "backup", "Backup")
	if !errors.Is(err, ErrNotAllowed) || !strings.HasPrefix(err.Error(), "This needs WRITE access. You have READ access to Notes.") {
		t.Errorf("got %v", err)
	}
}

// A key that is stopped while its call is under way is refused as one that never
// was. What a call needs is only for a key that works.
func TestAKeyStoppedMeanwhileIsRefusedAsAWrongOne(t *testing.T) {
	for what, stopped := range map[string]func(w *world, o *older) (raw string, stop func()){
		"a key from here": func(w *world, _ *older) (string, func()) {
			k, raw, err := w.MakeKey(Owner, "", "Phone", "x")
			w.must(err)
			return raw, func() { w.must(w.RemoveKey(k.ID)) }
		},
		"an older key": func(_ *world, o *older) (string, func()) { return "old", func() { o.owners = 0 } },
	} {
		t.Run(what, func(t *testing.T) {
			o := &older{owners: 1}
			w := open(t, func(c *Config) { c.Older = o })
			w.must(add(w, "shop", "Shop"))
			mux := http.NewServeMux()
			w.Handle(mux)
			const ask = `{"access":"read","project":"shop","holder":"Codex"}`
			wrong := post(mux, "nt_ow_never", "/v1/keys", strings.NewReader(ask))
			raw, stop := stopped(w, o)
			// The body is read after the key was let in, and before one is made.
			got := post(mux, raw, "/v1/keys", &onRead{Reader: strings.NewReader(ask), do: stop})
			if got.Code != http.StatusUnauthorized || got.Code != wrong.Code || got.Body.String() != wrong.Body.String() {
				t.Errorf("got %d %s, want what a wrong key gets: %d %s", got.Code, got.Body, wrong.Code, wrong.Body)
			}
			keys, err := w.Keys()
			w.must(err)
			for _, k := range keys {
				if k.Holder == "Codex" {
					t.Errorf("%+v was made", k)
				}
			}
		})
	}
}

func TestAnOlderKeyIsToldWhyItIsRefused(t *testing.T) {
	w := open(t, func(c *Config) { c.Older = &limited{} })
	mux := http.NewServeMux()
	w.Handle(mux)
	got := post(mux, "old", "/v1/keys", strings.NewReader(`{}`))
	if got.Code != http.StatusForbidden || !strings.Contains(got.Body.String(), "This needs OWNER access. You have access to Notes, with an older key.") {
		t.Errorf("got %d %s", got.Code, got.Body)
	}
}

func post(h http.Handler, raw, path string, body io.Reader) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", path, body)
	r.Header.Set("Authorization", "Bearer "+raw)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return rec
}

// onRead does something once, just before it is first read.
type onRead struct {
	io.Reader
	do func()
}

func (r *onRead) Read(p []byte) (int, error) {
	if r.do != nil {
		r.do()
		r.do = nil
	}
	return r.Reader.Read(p)
}
