package access

import "testing"

func TestStoppedWriterCannotAllowReportAfterRemoval(t *testing.T) {
	for _, reuse := range []string{"other", "shop"} {
		t.Run(reuse, func(t *testing.T) {
			whose := map[string]string{"backup": "shop"}
			var w *world
			var writer Key
			w = open(t, func(c *Config) {
				c.Whose = func(id string) (string, error) { return whose[id], nil }
				c.Removed = func(id string) error {
					delete(whose, "backup")
					if err := w.StopReports("backup"); err != nil {
						return err
					}
					_, err := w.AllowReport(writer, "backup", "Backup")
					w.is(err, ErrRemoving)
					return nil
				}
			})
			w.must(add(w, "shop", "Shop"))
			_, raw, err := w.oldKey(Write, "shop", "Writer", "Owner")
			w.must(err)
			writer, err = w.Who(raw) // an in-flight call has already authenticated
			w.must(err)
			before, err := w.AllowReport(writer, "backup", "Backup")
			w.must(err)
			w.must(w.RemoveProject("shop"))
			_, _, err = w.Collect(before)
			w.is(err, ErrNoKey)
			_, err = FindProject(w.db, "shop")
			w.is(err, ErrNotFound)

			w.now = w.now.Add(1)
			w.must(add(w, reuse, "Replacement"))
			whose["backup"] = reuse
			_, err = w.Who(raw)
			w.is(err, ErrNoKey)
			secret, err := w.AllowReport(writer, "backup", "Backup")
			var grants int
			w.must(w.db.QueryRow(`SELECT count(*) FROM access_requests
				WHERE access = 'report' AND subject = ? AND state = 'allowed'`, "backup").Scan(&grants))
			if err == nil || secret != "" || grants != 0 {
				t.Errorf("stopped writer: err=%v, secret returned=%t, allowed rows=%d; want rejection and no grant", err, secret != "", grants)
			}
			if secret == "" {
				return
			}
			// Follow an unexpected grant through placement and authentication separately.
			collected, report, err := w.Collect(secret)
			w.must(err)
			k, err := w.Who(report)
			w.must(err)
			t.Logf("Collect project=%q; Who project=%q access=%q subject=%q sees=%t changes=%t", collected.Project, k.Project, k.Access, k.Subject, k.Sees(), k.Changes())
			if collected.Project != reuse || k.Project != "" || k.Access != Report || k.Subject != "backup" || k.Sees() || k.Changes() {
				t.Error("unexpected report scope")
			}
		})
	}
}

func TestAppWriterCanAllowReportWithoutRegisteredProject(t *testing.T) {
	w := open(t, func(c *Config) { c.Older = &olderKeys{owners: 1} })
	writer := Key{ID: "old", Access: Write, Project: "external", Holder: "Writer", Older: true}
	secret, err := w.AllowReport(writer, "backup", "Backup")
	w.must(err)
	_, raw, err := w.Collect(secret)
	w.must(err)
	k, err := w.Who(raw)
	w.must(err)
	if k.Access != Report || k.Subject != "backup" || k.Sees() || k.Changes() {
		t.Error("expected a backup-only report key")
	}
}

func TestAKeyThatWasStoppedCannotAllowReport(t *testing.T) {
	for access, project := range map[string]string{Write: "shop", Owner: ""} {
		t.Run(access, func(t *testing.T) {
			w := open(t, nil)
			w.must(add(w, "shop", "Shop"))
			_, _, err := w.MakeOwnerKey("Mira's Mac", "x") // there has to be one left
			w.must(err)
			k, _, err := w.oldKey(access, project, "Claude", "x")
			w.must(err)
			_, err = w.AllowReport(k, "backup", "Backup")
			w.must(err)
			w.must(w.RemoveKey(k.ID))
			_, err = w.AllowReport(k, "backup", "Backup")
			w.is(err, ErrNoKey)
			k.Older = true // it is still one from here
			_, err = w.AllowReport(k, "backup", "Backup")
			w.is(err, ErrNoKey)
		})
	}
}

func TestAKeyAllowsReportOnlyAsWhatItIs(t *testing.T) {
	w := open(t, nil)
	w.must(add(w, "shop", "Shop"))
	w.must(add(w, "mail", "Mail"))
	k, _, err := w.oldKey(Read, "shop", "Claude", "x")
	w.must(err)
	k.Access = Write
	_, err = w.AllowReport(k, "backup", "Backup")
	w.is(err, ErrNoKey)
	k, _, err = w.oldKey(Write, "shop", "Claude", "x")
	w.must(err)
	k.Project = "mail"
	_, err = w.AllowReport(k, "backup", "Backup")
	w.is(err, ErrNoKey)
}

func TestAnOlderKeyCanAllowReport(t *testing.T) {
	w := open(t, func(c *Config) { c.Older = &olderKeys{owners: 1} })
	k, err := w.Who("old")
	w.must(err)
	_, err = w.AllowReport(k, "backup", "Backup")
	w.must(err)
}
