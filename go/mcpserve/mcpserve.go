// Package mcpserve is an app's MCP endpoint: the official library, handing each
// caller a server that holds only the tools its key may use. It keeps no
// sessions, so a key that is stopped stops at the next call.
package mcpserve

import (
	"bytes"
	"context"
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
	// Who reads the caller's key. access.ErrNoKey refuses it, and so does
	// access.ErrNotAllowed, in the error's own words: Store.NotAllowed has the
	// right ones.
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
	caller, err := s.Who(r)
	switch {
	case errors.Is(err, access.ErrNoKey):
		refuse(w, http.StatusUnauthorized, nil, -32001, access.ErrNoKey.Error())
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
	server := mcp.NewServer(&mcp.Implementation{Name: s.Name, Version: s.Version}, &mcp.ServerOptions{
		Instructions: strings.TrimSpace(s.Says(caller) + "\n\n" + s.Instructions(caller)),
		Capabilities: &mcp.ServerCapabilities{Tools: &mcp.ToolCapabilities{}},
	})
	for _, t := range s.Tools {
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
		text, encodeErr := plain(out)
		if encodeErr != nil {
			return nil, encodeErr
		}
		return &mcp.CallToolResult{
			Content:           []mcp.Content{&mcp.TextContent{Text: string(text)}},
			StructuredContent: json.RawMessage(text),
			IsError:           err != nil,
		}, nil
	}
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
