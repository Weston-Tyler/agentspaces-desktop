// Exercise the shipped helper's parent pipe and both ends of the wire. All
// identities, ports, and application bytes are generated for this test only.
package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

const loopback = "127.0.0.1"

func secret() []byte {
	b := make([]byte, tokenSize)
	rand.Read(b)
	return b
}

func TestInvalidSettingsNeverStartProxy(t *testing.T) {
	host := settings{Role: "host", Address: loopback, Port: 41001, Target: 41002, Token: secret()}
	invalid := []string{"{}\n", "{\n", strings.Repeat(" ", 4096) + "{}\n"}
	for _, change := range []func(*settings){
		func(s *settings) { s.Role = "other" },
		func(s *settings) { s.Address = "0.0.0.0" },
		func(s *settings) { s.Address = "::1" },
		func(s *settings) { s.Address = "203.0.113.1" },
		func(s *settings) { s.Address = "example.invalid" },
		func(s *settings) { s.Port = 0 },
		func(s *settings) { s.Target = 443 },
		func(s *settings) { s.Token = s.Token[:tokenSize-1] },
		func(s *settings) { s.Local = secret() },
		func(s *settings) { s.Role = "viewer"; s.Target = 0; s.Local = secret() },
		func(s *settings) { s.Role = "viewer"; s.Target = 0; s.Certificate = secret() },
		func(s *settings) { s.Role = "viewer"; s.Local = secret(); s.Certificate = secret() },
	} {
		s := host
		change(&s)
		b, err := json.Marshal(s)
		if err != nil {
			t.Fatal(err)
		}
		invalid = append(invalid, string(b)+"\n")
	}
	for i, input := range invalid {
		var out bytes.Buffer
		if err := run(strings.NewReader(input), &out); !errors.Is(err, unavailable) || out.Len() != 0 {
			t.Errorf("case %d: invalid settings reached transport startup", i)
		}
	}
}

type helper struct {
	ready
	parent *io.PipeWriter
	done   chan struct{}
}

func (h *helper) stop(t *testing.T) {
	t.Helper()
	h.parent.Close()
	select {
	case <-h.done:
	case <-time.After(3 * timeout):
		t.Error("helper did not exit after parent EOF")
	}
}

func start(t *testing.T, s settings) *helper {
	t.Helper()
	in, parent := io.Pipe()
	replies, out := io.Pipe()
	h := &helper{parent: parent, done: make(chan struct{})}
	go func() {
		defer close(h.done)
		defer in.Close()
		defer out.Close()
		_ = run(in, out)
	}()
	t.Cleanup(func() { h.stop(t) })
	defer replies.Close()
	if err := json.NewEncoder(parent).Encode(s); err != nil {
		t.Fatal(err)
	}
	if err := json.NewDecoder(replies).Decode(&h.ready); err != nil || h.Protocol != protocol {
		t.Fatalf("%s never became ready: %v", s.Role, err)
	}
	return h
}

func pair(t *testing.T) (*helper, settings, *net.TCPListener) {
	t.Helper()
	ip := net.ParseIP(loopback)
	target, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: ip})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { target.Close() })
	slot, err := net.ListenUDP("udp4", &net.UDPAddr{IP: ip})
	if err != nil {
		t.Fatal(err)
	}
	port := uint16(slot.LocalAddr().(*net.UDPAddr).Port)
	slot.Close()
	cfg := settings{Role: "host", Address: loopback, Port: port, Target: uint16(target.Addr().(*net.TCPAddr).Port), Token: secret()}
	host := start(t, cfg)
	if host.Port != 0 || len(host.Certificate) == 0 {
		t.Fatal("invalid host response")
	}
	return host, settings{Role: "viewer", Address: loopback, Port: port, Certificate: host.Certificate, Token: cfg.Token, Local: secret()}, target
}

func noForward(t *testing.T, target *net.TCPListener) {
	t.Helper()
	target.SetDeadline(time.Now().Add(100 * time.Millisecond))
	c, err := target.Accept()
	if err == nil {
		c.Close()
		t.Fatal("unexpected connection reached the application")
	}
	if !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatal(err)
	}
}

func TestWrongPeerNeverForwards(t *testing.T) {
	_, cfg, target := pair(t)
	other, err := ephemeral()
	if err != nil {
		t.Fatal(err)
	}
	for _, wrong := range []string{"token", "certificate"} {
		t.Run(wrong, func(t *testing.T) {
			bad := cfg
			if wrong == "token" {
				bad.Token = secret()
			} else {
				bad.Certificate = other.Certificate[0]
			}
			err := view(t.Context(), bad, func(ready) error {
				t.Error("unverified peer produced a local proxy")
				return unavailable
			})
			if err == nil {
				t.Fatal("unverified peer succeeded")
			}
			noForward(t, target)
		})
	}
}

func dial(t *testing.T, h *helper, key []byte, allowed bool) *net.TCPConn {
	t.Helper()
	c, err := net.DialTimeout("tcp4", net.JoinHostPort(loopback, strconv.Itoa(h.Port)), timeout)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	c.SetDeadline(time.Now().Add(3 * timeout))
	_, writeErr := c.Write(key)
	var ack [1]byte
	n, readErr := io.ReadFull(c, ack[:])
	if !allowed {
		if n != 0 || errors.Is(readErr, os.ErrDeadlineExceeded) {
			t.Fatalf("expected prompt refusal, received %d bytes, error %v", n, readErr)
		}
		return nil
	}
	if writeErr != nil || readErr != nil || ack[0] != 1 {
		t.Fatalf("viewer stream did not open: %v, %v", writeErr, readErr)
	}
	return c.(*net.TCPConn)
}

func acceptTarget(t *testing.T, target *net.TCPListener) *net.TCPConn {
	t.Helper()
	target.SetDeadline(time.Now().Add(timeout))
	c, err := target.AcceptTCP()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	c.SetDeadline(time.Now().Add(3 * timeout))
	return c
}

func TestLocalAuthenticationStreamLimitAndParentLoss(t *testing.T) {
	_, cfg, target := pair(t)
	v := start(t, cfg)
	dial(t, v, secret(), false)
	noForward(t, target)
	opts := options()
	if opts.MaxIncomingStreams != 8 || opts.MaxIncomingUniStreams != -1 || opts.Allow0RTT {
		t.Fatal("unexpected QUIC stream or early-data policy")
	}
	var active []*net.TCPConn
	for range 8 {
		dial(t, v, cfg.Local, true)
		active = append(active, acceptTarget(t, target))
	}
	dial(t, v, cfg.Local, false)
	noForward(t, target)
	v.stop(t)
	for _, c := range active {
		var b [1]byte
		if n, err := c.Read(b[:]); n != 0 || err == nil || errors.Is(err, os.ErrDeadlineExceeded) {
			t.Fatalf("target stayed open on parent loss: %v", err)
		}
	}
}

func TestBidirectionalExchangeAndHostShutdown(t *testing.T) {
	host, cfg, target := pair(t)
	v := start(t, cfg)
	c := dial(t, v, cfg.Local, true)
	server := acceptTarget(t, target)
	request := bytes.Repeat([]byte("request body\x00"), 100000)
	reply := bytes.Repeat([]byte("result\x00"), 7000)
	send := func(w *net.TCPConn, r *net.TCPConn, data []byte) {
		t.Helper()
		done := make(chan error, 1)
		go func() {
			_, err := w.Write(data)
			if err == nil {
				err = w.CloseWrite()
			}
			done <- err
		}()
		got, readErr := io.ReadAll(io.LimitReader(r, int64(len(data)+1)))
		if err := <-done; err != nil || readErr != nil || !bytes.Equal(got, data) {
			t.Fatalf("corrupt or incomplete stream: %d/%d bytes, write %v, read %v", len(got), len(data), err, readErr)
		}
	}
	send(c, server, request)
	send(server, c, reply)
	host.stop(t)
	select {
	case <-v.done:
	case <-time.After(3 * timeout):
		t.Fatal("viewer did not retire on host loss")
	}
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.ParseIP(loopback), Port: int(cfg.Port)})
	if err != nil {
		t.Fatalf("UDP port was not released: %v", err)
	}
	udp.Close()
}

// Exercise repeated failures on every platform. On Linux also check the OS's
// socket count after each attempt, before a process exit could hide a leak.
func TestFailedDialsStayBoundedAndRecover(t *testing.T) {
	_, cfg, target := pair(t)
	bad := cfg
	bad.Token = secret()
	count := func() int {
		files, err := os.ReadDir("/proc/self/fd")
		if err != nil {
			t.Fatal(err)
		}
		n := 0
		for _, f := range files {
			if path, _ := os.Readlink(filepath.Join("/proc/self/fd", f.Name())); strings.HasPrefix(path, "socket:") {
				n++
			}
		}
		return n
	}
	_, statErr := os.Stat("/proc/self/fd")
	baseline := 0
	if statErr == nil {
		baseline = count()
	}
	for i := range 120 {
		err := view(t.Context(), bad, func(ready) error {
			t.Fatal("invalid token reached the viewer")
			return unavailable
		})
		if err == nil {
			t.Fatal("bad token connected")
		}
		if statErr == nil {
			if n := count(); n > baseline+8 {
				t.Fatalf("socket growth after %d failures: %d -> %d", i+1, baseline, n)
			}
		}
	}
	noForward(t, target)
	v := start(t, cfg)
	dial(t, v, cfg.Local, true)
	acceptTarget(t, target)
}
