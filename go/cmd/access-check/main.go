// Command access-check starts a server from its profile and says whether it
// keeps to the access contract.
//
//	access-check [-quick] profile.json
//
// It takes about ten minutes, to see a report key run out that nobody collects.
// -quick leaves that part out. A request for any other key waits a day for the
// owner, so that one is always left out.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wolfyy970/companion-kit/go/accesscheck"
)

func main() {
	quick := flag.Bool("quick", false, "don't wait to see a report key run out")
	flag.Usage = func() { fmt.Fprintln(os.Stderr, "usage: access-check [-quick] profile.json") }
	flag.Parse()
	if flag.NArg() != 1 {
		flag.Usage()
		os.Exit(2)
	}
	passed, err := check(flag.Arg(0), *quick)
	if err != nil {
		fmt.Fprintln(os.Stderr, "access-check:", err)
		os.Exit(2)
	}
	if !passed {
		os.Exit(1)
	}
}

type output struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (o *output) Write(p []byte) (int, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.buf.Write(p)
}

func (o *output) String() string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.buf.String()
}

func check(path string, quick bool) (bool, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return false, err
	}
	var p accesscheck.Profile
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields() // a misspelt field would quietly check less
	if err := dec.Decode(&p); err != nil {
		return false, fmt.Errorf("read the profile: %w", err)
	}
	if len(p.Start) == 0 {
		return false, errors.New("the profile does not say how to start the server")
	}

	data, err := os.MkdirTemp("", "access-check-") // readable by its owner only
	if err != nil {
		return false, err
	}
	defer func() { _ = os.RemoveAll(data) }()
	port, err := freePort()
	if err != nil {
		return false, err
	}
	command := func(args []string, phrase string) *exec.Cmd {
		r := strings.NewReplacer("{data}", data, "{port}", strconv.Itoa(port), "{phrase}", phrase)
		filled := make([]string, len(args))
		for i, a := range args {
			filled[i] = r.Replace(a)
		}
		cmd := exec.Command(filled[0], filled[1:]...)
		cmd.Env = os.Environ()
		for k, v := range p.Env {
			cmd.Env = append(cmd.Env, k+"="+r.Replace(v))
		}
		return cmd
	}

	var log output
	server := command(p.Start, "")
	server.Stdout, server.Stderr = &log, &log
	if err := server.Start(); err != nil {
		return false, fmt.Errorf("start the server: %w", err)
	}
	ended := make(chan error, 1)
	go func() { ended <- server.Wait() }()
	defer func() {
		_ = server.Process.Kill() // it may have ended by itself
	}()

	base := "http://127.0.0.1:" + strconv.Itoa(port)
	if err := up(base+p.Health, ended); err != nil {
		return false, fmt.Errorf("%w. It printed:\n%s", err, log.String())
	}
	owner, err := firstOwner(p, base, data, command)
	if err != nil {
		return false, fmt.Errorf("get the first owner key: %w", err)
	}

	target := accesscheck.Target{Base: base, OwnerKey: owner, DataDir: data, Log: log.String, Wait: time.Sleep, Patience: time.Hour}
	if quick {
		target.Wait = nil
	}
	passed := true
	for _, r := range accesscheck.Run(p, target) {
		switch {
		case r.Skipped:
			fmt.Printf("SKIPPED %s\n", r.Part)
		case r.Absent:
			fmt.Printf("absent  %s\n", r.Part)
		case len(r.Failed) == 0:
			fmt.Printf("passed  %s\n", r.Part)
		default:
			passed = false
			fmt.Printf("FAILED  %s\n", r.Part)
			for _, f := range r.Failed {
				fmt.Printf("        - %s\n", f)
			}
		}
	}
	if passed {
		fmt.Printf("%s keeps to the access contract.\n", p.App)
	} else {
		fmt.Printf("%s does not keep to the access contract.\n", p.App)
	}
	return passed, nil
}

func freePort() (int, error) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer func() { _ = l.Close() }()
	return l.Addr().(*net.TCPAddr).Port, nil
}

func up(url string, ended <-chan error) error {
	tooLong := time.After(2 * time.Minute) // only to stop a hang
	for {
		if resp, err := http.Get(url); err == nil {
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return nil
			}
		}
		select {
		case err := <-ended:
			return fmt.Errorf("the server stopped before it answered (%v)", err)
		case <-tooLong:
			return fmt.Errorf("the server never answered %s", url)
		case <-time.After(50 * time.Millisecond):
		}
	}
}

// firstOwner gets the first owner key as a person would: out of the file the
// server left, or by asking and allowing it on the server's own machine.
func firstOwner(p accesscheck.Profile, base, data string, command func([]string, string) *exec.Cmd) (string, error) {
	if p.OwnerFile != "" {
		raw, err := os.ReadFile(filepath.Join(data, p.OwnerFile))
		return strings.TrimSpace(string(raw)), err
	}
	post := func(path string, body any, into any) error {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		resp, err := http.Post(base+path, "application/json", bytes.NewReader(raw))
		if err != nil {
			return err
		}
		defer func() { _ = resp.Body.Close() }()
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("POST %s: %s", path, resp.Status)
		}
		return json.NewDecoder(resp.Body).Decode(into)
	}
	var asked struct{ Request, Phrase string }
	if err := post("/v1/connect", map[string]string{"access": "owner", "holder": "access-check"}, &asked); err != nil {
		return "", err
	}
	if out, err := command(p.Allow, asked.Phrase).CombinedOutput(); err != nil {
		return "", fmt.Errorf("%w: %s", err, out)
	}
	var got struct{ Key string }
	if err := post("/v1/connect/key", map[string]string{"request": asked.Request}, &got); err != nil {
		return "", err
	}
	return got.Key, nil
}
