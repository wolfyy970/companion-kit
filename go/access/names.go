package access

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/mtibben/confusables"
)

// CheckName takes one line of ordinary text, in any alphabet. The owner reads
// it when they decide, so nothing in it may be unseen or reorder the words
// around it.
func CheckName(field, text string) (string, error) { return checkLine(field, text, 80) }

func checkLine(field, text string, most int) (string, error) {
	if !utf8.ValidString(text) {
		return "", refuse("%s must be text", field)
	}
	text = strings.Join(strings.FieldsFunc(text, func(r rune) bool { return r == ' ' }), " ")
	if text == "" || utf8.RuneCountInString(text) > most {
		return "", refuse("%s must be 1 to %d characters", field, most)
	}
	for _, r := range text {
		if !visible(r) && !shapes(r) {
			return "", refuse("%s must be one line of plain text", field)
		}
	}
	if strings.TrimFunc(text, shapes) == "" {
		return "", refuse("%s must be 1 to %d characters", field, most)
	}
	return text, nil
}

func visible(r rune) bool {
	const brailleBlank = '\u2800'
	return unicode.IsPrint(r) && !unicode.Is(unicode.Other_Default_Ignorable_Code_Point, r) && !unicode.Is(unicode.Variation_Selector, r) && r != brailleBlank
}

// shapes reports whether a character that can't be seen changes how the one
// beside it is drawn. Persian and Hindi are written with two of them, and
// emoji with others.
func shapes(r rune) bool {
	const nonJoiner, joiner = '\u200c', '\u200d'
	return r == nonJoiner || r == joiner || unicode.Is(unicode.Variation_Selector, r)
}

// looks is what a person sees in a name, by Unicode's list of lookalikes (UTS
// #39). Capitals and small letters are the same to a person, and different
// letters look alike in each, so there are three.
func looks(name string) [3]string {
	name = strings.Map(func(r rune) rune {
		if shapes(r) {
			return -1
		}
		return r
	}, name)
	return [3]string{
		strings.ToLower(confusables.Skeleton(name)),
		confusables.Skeleton(strings.ToLower(name)),
		confusables.Skeleton(strings.ToUpper(name)),
	}
}

func alike(a, b string) bool {
	x, y := looks(a), looks(b)
	return x[0] == y[0] || x[1] == y[1] || x[2] == y[2]
}

// lookalike finds another project whose name a person could take for this one.
func lookalike(q rowsQuerier, id, name string) (Project, bool, error) {
	projects, err := listProjects(q)
	if err != nil {
		return Project{}, false, err
	}
	for _, p := range projects {
		if p.ID != id && alike(p.Name, name) {
			return p, true, nil
		}
	}
	return Project{}, false, nil
}

// nameFree refuses a second project under a name that is taken, or that a
// person could take for it. The owner goes by the name when they tap Allow.
func nameFree(q rowsQuerier, id, name string) error {
	p, found, err := lookalike(q, id, name)
	if err == nil && found {
		return refuse("there is already a project called %s, with the id %s. Use that id if it is yours, or another name", p.Name, p.ID)
	}
	return err
}
