// device-quic carries unmodified Desktop TLS streams. Pairing and authorization
// stay in the companion. All process-private input travels over the parent pipe.
package main

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/netip"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/quic-go/quic-go"
)

const protocol = "agentspaces-device-quic/1"
const serverName = "desktop-pair.invalid"
const tokenSize = 32
const timeout = 2 * time.Second

var unavailable = errors.New("device transport unavailable")

type settings struct {
	Role        string `json:"role"`
	Address     string `json:"address"`
	Port        uint16 `json:"port"`
	Target      uint16 `json:"target"`
	Certificate []byte `json:"certificate"`
	Token       []byte `json:"token"`
	Local       []byte `json:"local"`
}

type ready struct {
	Protocol    string `json:"protocol"`
	Certificate []byte `json:"certificate,omitempty"`
	Port        int    `json:"port,omitempty"`
}

func (s settings) valid() bool {
	addr, err := netip.ParseAddr(s.Address)
	carrier := netip.MustParsePrefix("100.64.0.0/10")
	if err != nil || !addr.Is4() || !(addr.IsPrivate() || carrier.Contains(addr) || s.Address == "127.0.0.1") ||
		s.Port <= 1023 || len(s.Token) != tokenSize {
		return false
	}
	switch s.Role {
	case "host":
		return s.Target > 1023 && len(s.Certificate) == 0 && len(s.Local) == 0
	case "viewer":
		return s.Target == 0 && len(s.Local) == tokenSize && len(s.Certificate) > 0 && len(s.Certificate) <= 1024
	}
	return false
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--version" {
		fmt.Println(protocol)
		return
	}
	if len(os.Args) != 1 || run(os.Stdin, os.Stdout) != nil {
		os.Exit(1)
	}
}

func run(parent io.Reader, out io.Writer) error {
	r := bufio.NewReaderSize(parent, 4096)
	line, err := r.ReadSlice('\n')
	var s settings
	if err != nil || json.Unmarshal(line, &s) != nil || !s.valid() {
		return unavailable
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// EOF also covers the desktop exiting without a graceful shutdown.
	go func() { _, _ = r.ReadByte(); cancel() }()
	publish := func(v ready) error { v.Protocol = protocol; return json.NewEncoder(out).Encode(v) }
	if s.Role == "host" {
		return serve(ctx, s, publish)
	}
	return view(ctx, s, publish)
}

func options() *quic.Config {
	return &quic.Config{HandshakeIdleTimeout: timeout, MaxIdleTimeout: 45 * time.Second, KeepAlivePeriod: 15 * time.Second,
		MaxIncomingStreams: 8, MaxIncomingUniStreams: -1, MaxStreamReceiveWindow: 1024 * 1024,
		MaxConnectionReceiveWindow: 4 * 1024 * 1024, Allow0RTT: false}
}

// A short-lived outer TLS identity, distributed inside an already attested
// pairing response. The underlying device keys never leave Desktop.
func ephemeral() (tls.Certificate, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, err
	}
	now := time.Now()
	t := &x509.Certificate{SerialNumber: big.NewInt(1), DNSNames: []string{serverName},
		NotBefore: now.Add(-time.Hour), NotAfter: now.AddDate(1, 0, 0),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, t, t, &key.PublicKey, key)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, err
}

func serve(ctx context.Context, s settings, publish func(ready) error) error {
	cert, err := ephemeral()
	if err != nil {
		return err
	}
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.ParseIP(s.Address), Port: int(s.Port)})
	if err != nil {
		return err
	}
	defer udp.Close()
	slots := make(chan struct{}, 64)
	tr := &quic.Transport{Conn: udp, VerifySourceAddress: func(net.Addr) bool { return true },
		ConnContext: func(c context.Context, _ *quic.ClientInfo) (context.Context, error) {
			select {
			case slots <- struct{}{}:
				context.AfterFunc(c, func() { <-slots })
				return c, nil
			default:
				return nil, unavailable
			}
		}}
	defer tr.Close()
	listener, err := tr.Listen(&tls.Config{Certificates: []tls.Certificate{cert}, NextProtos: []string{protocol}, MinVersion: tls.VersionTLS13}, options())
	if err != nil {
		return err
	}
	defer listener.Close()
	if err = publish(ready{Certificate: cert.Certificate[0]}); err != nil {
		return err
	}
	// Let each connection transmit its own close before releasing the
	// shared UDP transport, including when the parent disappears.
	ctx, stop := context.WithCancel(ctx)
	var peers sync.WaitGroup
	defer func() { stop(); peers.Wait() }()
	streams := make(chan struct{}, 64)
	for {
		conn, err := listener.Accept(ctx)
		if err != nil {
			return err
		}
		peers.Go(func() { accept(ctx, conn, s, streams) })
	}
}

func accept(ctx context.Context, conn *quic.Conn, s settings, slots chan struct{}) {
	defer conn.CloseWithError(0, "")
	stop := context.AfterFunc(ctx, func() { conn.CloseWithError(0, "") })
	defer stop()
	auth, done := context.WithTimeout(ctx, timeout)
	defer done()
	// Authenticate before allowing a stream to reach even the inner TLS server.
	first, err := conn.AcceptStream(auth)
	if err != nil {
		return
	}
	first.SetDeadline(time.Now().Add(timeout))
	if !matches(first, s.Token) {
		return
	}
	first.CancelRead(0)
	if _, err = first.Write([]byte{1}); err != nil {
		return
	}
	first.Close()
	done()
	target := net.JoinHostPort("127.0.0.1", strconv.Itoa(int(s.Target)))
	for {
		stream, err := conn.AcceptStream(ctx)
		if err != nil {
			return
		}
		select {
		case slots <- struct{}{}:
			go func() {
				defer func() { <-slots }()
				stream.SetDeadline(time.Now().Add(timeout))
				if !matches(stream, []byte{1}) {
					abort(stream)
					return
				}
				tcp, err := net.DialTimeout("tcp4", target, timeout)
				if err != nil {
					abort(stream)
					return
				}
				if _, err = stream.Write([]byte{1}); err != nil {
					tcp.Close()
					abort(stream)
					return
				}
				pipe(tcp, stream)
			}()
		default:
			abort(stream)
		}
	}
}

func matches(r io.Reader, want []byte) bool {
	b := make([]byte, len(want))
	_, err := io.ReadFull(r, b)
	return err == nil && hmac.Equal(b, want)
}

func open(conn *quic.Conn, hello []byte) (*quic.Stream, error) {
	stream, err := conn.OpenStream()
	if err != nil {
		return nil, err
	}
	stream.SetDeadline(time.Now().Add(timeout))
	if _, err = stream.Write(hello); err != nil || !matches(stream, []byte{1}) {
		abort(stream)
		return nil, unavailable
	}
	return stream, nil
}

func view(ctx context.Context, s settings, publish func(ready) error) error {
	cert, err := x509.ParseCertificate(s.Certificate)
	if err != nil {
		return err
	}
	roots := x509.NewCertPool()
	roots.AddCert(cert)
	config := &tls.Config{RootCAs: roots, ServerName: serverName, NextProtos: []string{protocol}, MinVersion: tls.VersionTLS13}
	cfg := options()
	cfg.MaxIncomingStreams = -1
	dest := net.JoinHostPort(s.Address, strconv.Itoa(int(s.Port)))
	dial, cancel := context.WithTimeout(ctx, timeout)
	conn, err := quic.DialAddr(dial, dest, config, cfg)
	cancel()
	if err != nil {
		return err
	}
	defer conn.CloseWithError(0, "")
	first, err := open(conn, s.Token)
	if err != nil {
		return err
	}
	first.Close()
	first.CancelRead(0)
	local, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer local.Close()
	stop := context.AfterFunc(ctx, func() { local.Close() })
	defer stop()
	gone := context.AfterFunc(conn.Context(), func() { local.Close() })
	defer gone()
	if err = publish(ready{Port: local.Addr().(*net.TCPAddr).Port}); err != nil {
		return err
	}
	slots := make(chan struct{}, 8)
	for {
		tcp, err := local.Accept()
		if err != nil {
			return err
		}
		select {
		case slots <- struct{}{}:
			go func() {
				defer func() { <-slots }()
				tcp.SetDeadline(time.Now().Add(timeout))
				if !matches(tcp, s.Local) {
					tcp.Close()
					return
				}
				stream, err := open(conn, []byte{1})
				if err != nil {
					tcp.Close()
					return
				}
				if _, err = tcp.Write([]byte{1}); err != nil {
					tcp.Close()
					abort(stream)
					return
				}
				pipe(tcp, stream)
			}()
		default:
			tcp.Close()
		}
	}
}

func abort(stream *quic.Stream) { stream.CancelRead(1); stream.CancelWrite(1) }
func pipe(tcp net.Conn, stream *quic.Stream) {
	defer tcp.Close()
	tcp.SetDeadline(time.Time{})
	stream.SetDeadline(time.Time{})
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		if _, err := io.Copy(stream, tcp); err != nil {
			abort(stream)
			return
		}
		stream.Close()
	}()
	if _, err := io.Copy(tcp, stream); err != nil {
		tcp.Close()
		abort(stream)
	} else {
		tcp.(*net.TCPConn).CloseWrite()
		tcp.SetReadDeadline(time.Now().Add(5 * time.Second))
	}
	<-finished
}
