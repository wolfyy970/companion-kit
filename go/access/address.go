package access

import (
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// BaseURL is the address the caller reached the server at.
func BaseURL(r *http.Request) string {
	scheme := "http"
	if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") {
		scheme = "https"
	}
	return scheme + "://" + r.Host
}

// Address is where somebody on another machine reaches the server and may ask
// for a key. It is BaseURL, unless that only works on this machine or leads
// through a proxy that keys are not given out through. Then it is this
// machine's own address on its network, if the server answers there.
func (s *Store) Address(r *http.Request) string {
	base := BaseURL(r)
	u, err := url.Parse(base)
	if err == nil && !thisMachine(u.Hostname()) && (s.cfg.ThroughProxy || !proxied(r)) {
		return base
	}
	local, ok := r.Context().Value(http.LocalAddrContextKey).(net.Addr)
	if !ok {
		return base
	}
	_, port, err := net.SplitHostPort(local.String())
	if err != nil {
		return base
	}
	host := networkAddress()
	if host == "" {
		return base
	}
	there := net.JoinHostPort(host, port)
	conn, err := net.DialTimeout("tcp", there, time.Second) // it may listen on this machine only
	if err != nil {
		return base
	}
	_ = conn.Close()
	return "http://" + there
}

func thisMachine(host string) bool {
	ip := net.ParseIP(host)
	return strings.EqualFold(host, "localhost") || ip != nil && ip.IsLoopback()
}

// networkAddress is the address this machine uses to reach others. Opening a
// UDP socket picks the route and sends nothing.
func networkAddress() string {
	conn, err := net.Dial("udp4", "192.0.2.1:9") // an address set aside for examples
	if err != nil {
		return ""
	}
	defer func() { _ = conn.Close() }()
	if a, ok := conn.LocalAddr().(*net.UDPAddr); ok && !a.IP.IsLoopback() {
		return a.IP.String()
	}
	return ""
}

// proxied reports whether something between the caller and the server said so.
func proxied(r *http.Request) bool {
	for _, h := range []string{"Forwarded", "X-Forwarded-For", "X-Real-Ip", "Cf-Connecting-Ip"} {
		if r.Header.Get(h) != "" {
			return true
		}
	}
	return false
}
