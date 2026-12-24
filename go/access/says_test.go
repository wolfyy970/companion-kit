package access

import (
	"errors"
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
