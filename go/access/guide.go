package access

import (
	"cmp"
	_ "embed"
	"strings"
	"unicode"
)

//go:embed guide.md
var guide string

// Guide is the part of an app's llms.txt that gets an agent from the server's
// address to a key and its tools. base is the address the agent reached it at.
func (s *Store) Guide(base string) string {
	return strings.NewReplacer(
		"{app}", s.cfg.App,
		"{base}", base,
		"{folder}", cmp.Or(s.cfg.Folder, "~/."+strings.ToLower(strings.ReplaceAll(s.cfg.App, " ", "-"))),
		"{key_env}", keyEnv(s.cfg.App),
		"{can_read}", s.cfg.Can.Read,
		"{can_write}", s.cfg.Can.Write,
	).Replace(guide)
}

// keyEnv is the environment variable a key for the app goes in, the same in
// every environment an agent may run in: NOTES_KEY for Notes.
func keyEnv(app string) string {
	return strings.Map(func(r rune) rune {
		if r < unicode.MaxASCII && (unicode.IsLetter(r) || unicode.IsDigit(r)) {
			return unicode.ToUpper(r)
		}
		return '_'
	}, app) + "_KEY"
}
