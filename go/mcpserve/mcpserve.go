// Package mcpserve is an app's MCP endpoint: the official library, handing each
// caller a server that holds only the tools its key may use. It keeps no
// sessions, so a key that is stopped stops at the next call.
package mcpserve

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/wolfyy970/companion-kit/go/access"
)

const defaultMaxBody = 64 << 10

// Tool is one thing an agent can do. C is who the app says is calling.
type Tool[C any] struct {
	Name        string
	Description string
	// ReadOnly means any key that may see may use it. It is also what agents
	// are told, so the two can't disagree.
	ReadOnly bool
	Input    map[string]any // a JSON Schema for an object
	// Run answers with an object. When it fails, an answer that is not nil is
	// sent as the failure, instead of the error's text.
	Run func(ctx context.Context, caller C, args json.RawMessage) (any, error)
}

// Server answers MCP over Streamable HTTP. Every field but MaxBody is needed.
type Server[C any] struct {
	Name, Version string
	Tools         []Tool[C]
	// Access knows the agents. One that has not registered is offered the tool
	// for that and nothing else, and doesn't get as far as Who.
	Access *access.Store
	// Who reads who is calling: Store.Caller, and what the app makes of it.
	// access.ErrNoKey refuses it, and so does access.ErrNotAllowed, in the error's
	// own words: Store.NotAllowed has the right ones.
	Who func(*http.Request) (C, error)
	// May says whether a caller may use a tool. It decides what is listed and
	// what is run.
	May func(C, Tool[C]) bool
	// Says is the line that tells a caller which access they have:
	// Store.Says. A connecting agent is told it before anything else, and an
	// agent that is refused a tool is told it again.
	Says func(C) string
	// Instructions is what a connecting agent is told after that, about the app.
	Instructions func(C) string
	// Text puts an error in words that are safe to send.
	Text    func(error) string
	MaxBody int64
}

func (s *Server[C]) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		refuse(w, http.StatusMethodNotAllowed, nil, -32600, "only POST is supported here")
		return
	}
	r, k, err := s.Access.Called(r)
	if err != nil && !errors.Is(err, access.ErrNoKey) { // Who may know the key
		log.Printf("mcp: read key: %v", err)
		refuse(w, http.StatusInternalServerError, nil, -32603, "the key could not be checked")
		return
	}
	var caller C
	if !k.Unregistered() {
		caller, err = s.Who(r)
	}
	switch {
	case errors.Is(err, access.ErrNoKey):
		refuse(w, http.StatusUnauthorized, nil, -32001, access.Refusal(err))
		return
	case errors.Is(err, access.ErrNotAllowed):
		refuse(w, http.StatusForbidden, nil, -32003, err.Error())
		return
	case err != nil:
		log.Printf("mcp: read key: %v", err)
		refuse(w, http.StatusInternalServerError, nil, -32603, "the key could not be checked")
		return
	}

	limit := s.MaxBody
	if limit <= 0 {
		limit = defaultMaxBody
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil {
		var big *http.MaxBytesError
		if errors.As(err, &big) {
			refuse(w, http.StatusRequestEntityTooLarge, nil, -32600, "the request is too large")
		} else {
			refuse(w, http.StatusBadRequest, nil, -32700, "the request could not be read")
		}
		return
	}

	// The library would say that a tool this caller may not use does not
	// exist. An agent is better told that its key is the reason.
	var call struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
		Params *struct {
			Name string `json:"name"`
		} `json:"params"`
	}
	valid := json.Unmarshal(body, &call) == nil // the library says what is wrong with it
	if valid && call.Method == "initialize" && call.Params == nil {
		// Some callers leave these out. The library wants them.
		var whole map[string]json.RawMessage
		if json.Unmarshal(body, &whole) == nil {
			whole["params"] = json.RawMessage("{}")
			body, _ = json.Marshal(whole) // it was JSON a moment ago
		}
	}
	tools, instructions := s.Tools, ""
	if k.Unregistered() {
		if call.Method == "tools/call" && call.Params != nil && call.Params.Name != register {
			refuse(w, http.StatusForbidden, call.ID, -32003, s.Access.NotAllowed(k, access.Read).Error())
			return
		}
		tools, instructions = nil, s.Access.Says(k)
	} else {
		instructions = strings.TrimSpace(s.Says(caller) + "\n\n" + s.Instructions(caller))
	}
	session := r.Header.Get(sessionHeader)
	if k.Shared && call.Method == "initialize" {
		// A name for this connection, which the caller sends with every call. It is
		// what an agent is known by that can set no header of its own.
		session = rand.Text()
		w = &named{ResponseWriter: w, session: session}
	}
	server := mcp.NewServer(&mcp.Implementation{Name: s.Name, Version: s.Version}, &mcp.ServerOptions{
		Instructions: instructions,
		Capabilities: &mcp.ServerCapabilities{Tools: &mcp.ToolCapabilities{}},
	})
	if k.Shared {
		server.AddTool(RegisterTool(), func(_ context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			return CallRegister(s.Access, k, session, req.Params.Arguments)
		})
	}
	for _, t := range tools {
		if s.May(caller, t) {
			server.AddTool(&mcp.Tool{
				Name: t.Name, Description: t.Description, InputSchema: t.Input,
				Annotations: &mcp.ToolAnnotations{ReadOnlyHint: t.ReadOnly},
			}, s.handler(caller, t))
		} else if call.Method == "tools/call" && call.Params != nil && call.Params.Name == t.Name {
			needs := access.Write
			if t.ReadOnly {
				needs = access.Read
			}
			refuse(w, http.StatusForbidden, call.ID, -32003, access.Needs(t.Name, needs, s.Says(caller)))
			return
		}
	}

	r = r.Clone(r.Context())
	r.Header.Del(sessionHeader) // it is ours, and the library keeps none
	r.Body = io.NopCloser(bytes.NewReader(body))
	// The library turns away callers that leave these out. Ours always have.
	r.Header.Set("Accept", "application/json, text/event-stream")
	r.Header.Set("Content-Type", "application/json")
	mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{
		Stateless:    true,
		JSONResponse: true,
		// It would refuse callers who come through a proxy on this machine. A
		// web page can't get in this way either: it has no key.
		DisableLocalhostProtection: true,
	}).ServeHTTP(&unstored{ResponseWriter: w}, r)
}

const (
	register      = "register"
	sessionHeader = "Mcp-Session-Id"
)

const registration = `{"type":"object","properties":{
	"apps":{"type":"array","minItems":1,"maxItems":20,"description":"What you work on: the id of an app that is here, or the name of a new one, and its repo if it has one. Adding one takes write access",
		"items":{"anyOf":[{"type":"string"},{"type":"object","properties":{"name":{"type":"string"},"repo":{"type":"string","description":"Such as example/shop"}},"required":["name"]}]}},
	"agent":{"type":"string","description":"Your own name, as the owner knows it"},
	"runs_in":{"type":"string","description":"The program, and the room or machine, such as a terminal on the office laptop"},
	"purpose":{"type":"string","description":"One sentence: what you need the access for. May be left out"}}}`

// RegisterTool returns the register definition for tools/list. Offer it only
// for shared keys, and as the only tool while the caller is unregistered.
func RegisterTool() *mcp.Tool {
	return &mcp.Tool{
		Name: register, InputSchema: json.RawMessage(registration), Annotations: &mcp.ToolAnnotations{IdempotentHint: true},
		Description: "Says who you are and which apps you work on. Do this before anything else, and again when your apps change. GET /v1/me has the apps that are here, and so has the answer when you leave everything out.",
	}
}

// CallRegister runs register for a transport that handles its own JSON-RPC.
// Authenticate each request with store.Caller first. Pass the resulting key,
// the MCP session id (or "") and params.arguments. Tool failures are returned
// in the result's IsError, just as they are by Server.
func CallRegister(store *access.Store, k access.Key, session string, args json.RawMessage) (*mcp.CallToolResult, error) {
	if !k.Shared {
		return result(map[string]string{"error": "only a shared agent key can register"}, true)
	}
	var err error
	var input *access.InputError
	args = bytes.TrimSpace(args)
	if len(args) > 0 && string(args) != "null" && string(args) != "{}" {
		var r access.Registration
		if err = json.Unmarshal(args, &r); err == nil {
			k, err = store.Register(k, session, r)
		} else if !errors.As(err, &input) {
			err = &access.InputError{Text: "send text where text is expected"}
		}
	}
	var me map[string]any
	if err == nil {
		me, err = store.Me(k)
	}
	if err != nil {
		text := "something went wrong in the server. Its log says what"
		if errors.As(err, &input) || errors.Is(err, access.ErrRemoving) || errors.Is(err, access.ErrNoKey) || errors.Is(err, access.ErrNotAllowed) {
			text = err.Error()
		} else {
			log.Printf("mcp: register: %v", err)
		}
		return result(map[string]string{"error": text}, true)
	}
	return result(me, false)
}

// named gives a connection its name with the answer, as the last to do so: the
// library takes out what it hasn't set.
type named struct {
	http.ResponseWriter
	session string
}

func (w *named) WriteHeader(status int) {
	w.Header().Set(sessionHeader, w.session)
	w.ResponseWriter.WriteHeader(status)
}

func (w *named) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// unstored keeps answers out of every cache. The library allows some.
type unstored struct {
	http.ResponseWriter
	begun bool
}

func (w *unstored) WriteHeader(status int) {
	w.begun = true
	w.Header().Set("Cache-Control", "no-store")
	w.ResponseWriter.WriteHeader(status)
}

func (w *unstored) Write(p []byte) (int, error) {
	if !w.begun {
		w.WriteHeader(http.StatusOK)
	}
	return w.ResponseWriter.Write(p)
}

func (w *unstored) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (s *Server[C]) handler(caller C, t Tool[C]) mcp.ToolHandler {
	return func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
		args := req.Params.Arguments
		if len(bytes.TrimSpace(args)) == 0 || string(args) == "null" {
			args = json.RawMessage("{}")
		}
		out, err := t.Run(ctx, caller, args)
		if err != nil && out == nil {
			out = map[string]string{"error": s.Text(err)}
		}
		return result(out, err != nil)
	}
}

func result(out any, failed bool) (*mcp.CallToolResult, error) {
	text, err := plain(out)
	if err != nil {
		return nil, err
	}
	return &mcp.CallToolResult{
		Content:           []mcp.Content{&mcp.TextContent{Text: string(text)}},
		StructuredContent: json.RawMessage(text),
		IsError:           failed,
	}, nil
}

// plain is JSON as an agent reads it, with <, > and & left as they are.
func plain(v any) ([]byte, error) {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	err := e.Encode(v)
	return bytes.TrimRight(b.Bytes(), "\n"), err
}

func refuse(w http.ResponseWriter, status int, id json.RawMessage, code int, text string) {
	if len(bytes.TrimSpace(id)) == 0 {
		id = json.RawMessage("null")
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{ // the caller has gone if this fails
		"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": text},
	})
}
