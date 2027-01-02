import ai.badmonkey.agentspaces.api.spi.TransportConnection;
import ai.badmonkey.agentspaces.identity.PeerIdentity;
import ai.badmonkey.agentspaces.transport.quic.QuicTransport;
import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Exercise the relay's real QUIC client against a silent loopback socket.
 * One transport lives across every retry, just as it does in the relay.
 * Never contact a configured peer or wait for GC to reclaim a resource.
 */
public final class NativeRelayLeakContract {
    static final int ATTEMPTS = 300;
    static final int PROCESS_UDP_BOUND = 16;
    static final long PID = ProcessHandle.current().pid();
    static final boolean LINUX = System.getProperty("os.name").startsWith("Linux");

    static void require(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    // /proc/self/net describes the network namespace, not the process. Only
    // count sockets with inodes in this JVM's descriptor table.
    record Sample(int udp, int fds) {}
    static Sample sample() throws IOException {
        if (!LINUX) return new Sample(-1, -1); // Windows runner samples the exact PID.
        var owned = new HashSet<String>();
        int descriptors = 0;
        try (var paths = Files.list(Path.of("/proc/self/fd"))) {
            for (Path fd : paths.toList()) {
                try {
                    String link = Files.readSymbolicLink(fd).toString();
                    if (link.startsWith("socket:[")) owned.add(link.substring(8, link.length() - 1));
                    descriptors++;
                } catch (NoSuchFileException vanished) {
                    // Another JVM thread closed a descriptor since enumeration.
                }
            }
        }
        int sockets = 0;
        for (String name : List.of("udp", "udp6")) {
            Path table = Path.of("/proc/self/net", name);
            if (name.equals("udp6") && Files.notExists(table)) continue;
            try (var lines = Files.lines(table)) {
                sockets += (int) lines.skip(1).map(line -> line.trim().split("\\s+", 11))
                    .filter(fields -> fields.length >= 10 && owned.contains(fields[9])).count();
            }
        }
        require(sockets <= PROCESS_UDP_BOUND, "Exceeded safe process UDP ceiling: " + sockets);
        return new Sample(sockets, descriptors);
    }

    static void report(String phase, QuicTransport client, int attempts, Sample os) {
        System.out.printf(Locale.ROOT,
            "RELAY_LEAK phase=%s pid=%d attempts=%d current=%d peak=%d limit=%d processUdp=%d fds=%d%n",
            phase, PID, attempts, client.openUdpChannels(), client.peakUdpChannels(),
            client.udpLimit(), os.udp, os.fds);
        System.out.flush();
    }

    static void awaitCount(QuicTransport client, int expected) throws Exception {
        long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (client.openUdpChannels() != expected && System.nanoTime() < end) Thread.sleep(5);
        require(client.openUdpChannels() == expected, "Expected " + expected
            + " open channels, found " + client.openUdpChannels());
    }

    enum IdleState { WAIT, SETTLED, EXPIRED }
    static IdleState idleState(Sample warm, Sample previous, Sample now, long elapsedNanos) {
        if (elapsedNanos > TimeUnit.SECONDS.toNanos(2)) return IdleState.EXPIRED;
        int limit = warm.fds + 4;
        return previous != null && previous.udp == warm.udp && now.udp == warm.udp
            && previous.fds <= limit && now.fds <= limit
            ? IdleState.SETTLED : IdleState.WAIT;
    }

    static void checkIdleState() {
        var warm = new Sample(1, 47);
        var high = new Sample(1, 52);
        var open = new Sample(2, 48);
        require(idleState(warm, open, warm, 0) == IdleState.WAIT, "Accepted unsettled UDP endpoints");
        require(idleState(warm, warm, open, 0) == IdleState.WAIT, "Accepted an extra UDP endpoint");
        require(idleState(warm, open, open, TimeUnit.SECONDS.toNanos(3)) == IdleState.EXPIRED,
            "A persistent UDP socket escaped the deadline");
        require(idleState(warm, high, high, 0) == IdleState.WAIT, "Accepted sustained descriptor drift");
        require(idleState(warm, high, high, TimeUnit.SECONDS.toNanos(3)) == IdleState.EXPIRED,
            "Sustained descriptor drift escaped the deadline");
        require(idleState(warm, warm, high, 0) == IdleState.WAIT, "Accepted a descriptor rebound");
        require(idleState(warm, high, warm, 0) == IdleState.WAIT, "Accepted a single idle sample");
        require(idleState(warm, warm, warm, 0) == IdleState.SETTLED, "Rejected stable idle samples");
    }

    static Sample awaitIdle(QuicTransport client, Sample warm) throws Exception {
        // Netty can signal close before selector deregistration finishes.
        // /proc/self/fd and the UDP tables are also read at different times.
        long start = System.nanoTime();
        Sample previous = null;
        while (true) {
            var now = sample();
            require(client.openUdpChannels() == 0, "A UDP channel reopened while idle");
            var state = idleState(warm, previous, now, System.nanoTime() - start);
            require(state != IdleState.EXPIRED, "Idle UDP sockets or descriptors failed to settle: warm=" + warm
                + " previous=" + previous + " current=" + now);
            if (state == IdleState.SETTLED) return now;
            previous = now;
            Thread.sleep(20);
        }
    }

    static boolean causedBy(Throwable failure, Class<?> type) {
        for (Throwable e = failure; e != null; e = e.getCause()) if (type.isInstance(e)) return true;
        return false;
    }

    static void timeout(QuicTransport client, String endpoint, long millis) throws Exception {
        try (var ignored = client.dial(endpoint, millis)) {
            throw new AssertionError("A silent endpoint accepted a QUIC connection");
        } catch (IOException e) {
            // Do not pass because a native library is missing, a bind failed
            // or admission was permanently disabled after the first failure.
            if (!causedBy(e, TimeoutException.class) && !causedBy(e, SocketTimeoutException.class)) throw e;
        }
        awaitCount(client, 0);
    }

    static void interruptedDial(QuicTransport client, String endpoint, boolean beforeBind,
                                AtomicReference<Throwable> error) {
        try {
            if (beforeBind) Thread.currentThread().interrupt();
            try (var ignored = client.dial(endpoint, 10_000)) {
                throw new AssertionError("Unexpected accepted connection during interruption");
            } catch (IOException e) {
                if (!Thread.currentThread().isInterrupted()) throw e;
            }
        } catch (Throwable failure) {
            error.compareAndSet(null, failure);
        }
    }

    static void interruptsAndLimit(QuicTransport client, String endpoint, DatagramSocket sink)
            throws Exception {
        var error = new AtomicReference<Throwable>();
        var early = Thread.ofPlatform().start(() -> interruptedDial(client, endpoint, true, error));
        early.join(5000);
        require(!early.isAlive(), "A pre-interrupted dial failed to return");
        if (error.get() != null) throw new AssertionError("Pre-bind interrupt not preserved", error.get());
        awaitCount(client, 0);

        var workers = new ArrayList<Thread>();
        var packet = new DatagramPacket(new byte[4096], 4096);
        // Drain old handshake packets. Each new worker must put an actual new
        // UDP port on the wire before its handshake is interrupted.
        sink.setSoTimeout(75);
        try { while (true) sink.receive(packet); } catch (SocketTimeoutException drained) {}
        sink.setSoTimeout(5000);
        var ports = new HashSet<Integer>();
        try {
            for (int i = 1; i <= client.udpLimit(); i++) {
                workers.add(Thread.ofPlatform().start(() -> interruptedDial(client, endpoint, false, error)));
                awaitCount(client, i);
                long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
                while (ports.size() < i && System.nanoTime() < end) {
                    sink.receive(packet);
                    ports.add(packet.getPort());
                }
                require(ports.size() == i, "Dial never emitted a handshake packet");
            }
            var full = sample();
            if (LINUX) require(full.udp == 1 + client.udpLimit(), "OS and channel counters disagree");
            report("saturated", client, ATTEMPTS, full);
            if (!LINUX) Thread.sleep(1500); // Give the external Windows sampler a complete interval.
            try (var ignored = client.dial(endpoint, 250)) {
                throw new AssertionError("An over-limit dial succeeded");
            } catch (IOException e) {
                String reason = String.valueOf(e.getMessage()).toLowerCase(Locale.ROOT);
                if (!(reason.contains("limit") || reason.contains("cap")) || causedBy(e, TimeoutException.class)) throw e;
            }
            require(client.peakUdpChannels() == client.udpLimit(), "Exceeded or failed to hit channel cap");
            require(client.openUdpChannels() == client.udpLimit(), "Refusal displaced another dial");
        } finally {
            for (Thread worker : workers) worker.interrupt();
            for (Thread worker : workers) worker.join(5000);
        }
        require(workers.stream().noneMatch(Thread::isAlive), "A dial worker survived interruption");
        if (error.get() != null) throw new AssertionError("Post-bind interrupt not preserved", error.get());
        awaitCount(client, 0);
    }

    static void successfulHandoff() throws Exception {
        // Verify that the handoff path retains the UDP channel while connected.
        // Neither peer's close may retire the listener used by the next dial.
        String address;
        try (var probe = new DatagramSocket(0, InetAddress.getByName("127.0.0.1"))) {
            address = "127.0.0.1:" + probe.getLocalPort();
        }
        var accepted = new ArrayBlockingQueue<TransportConnection>(1);
        try (var server = new QuicTransport(PeerIdentity.generate());
             var client = new QuicTransport(PeerIdentity.generate())) {
            try (var listener = server.listen(address, accepted::add)) {
                for (boolean peerCloses : List.of(false, true)) {
                    try (var dialed = client.dial(address)) {
                        dialed.send(new byte[]{42});
                        try (var peer = accepted.poll(5, TimeUnit.SECONDS)) {
                            require(peer != null, "Server did not receive a successful client dial");
                            require(client.openUdpChannels() == 1, "Lost UDP ownership before handoff");
                            if (!peerCloses) dialed.close();
                            else {
                                // No client close listener is installed yet.
                                peer.close();
                                awaitCount(client, 0);
                            }
                        }
                    }
                    awaitCount(client, 0);
                    require(server.openUdpChannels() == 1, "Peer close retired the server listener");
                }
            }
            awaitCount(server, 0);
        }
    }

    static void awaitObservation(String phase) throws Exception {
        // A fresh working directory belongs to this child and its sampler.
        // Windows console encodings can add a preamble to redirected stdin.
        Path marker = Path.of("sampled-" + phase);
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        while (!Files.isRegularFile(marker)) {
            require(System.nanoTime() < deadline, "Missing observation of " + phase);
            Thread.sleep(25);
        }
    }

    public static void main(String[] args) throws Exception {
        // The Windows sampler reads the endpoint table and handle count
        // separately. Do not let the next group of workers race those reads.
        boolean sampled = args.length == 1 && args[0].equals("--windows-sampler");
        if (LINUX) checkIdleState();
        successfulHandoff();
        try (var sink = new DatagramSocket(0, InetAddress.getByName("127.0.0.1"));
             var client = new QuicTransport(PeerIdentity.generate())) {
            String endpoint = "127.0.0.1:" + sink.getLocalPort();
            require(client.udpLimit() > 0 && client.udpLimit() < PROCESS_UDP_BOUND, "Unsafe client cap");
            timeout(client, endpoint, 150);
            // Initialize the JVM, compiler and Netty workers before comparing
            // Windows process handles. Assert socket release on every warm-up.
            for (int i=0; i<75; i++) timeout(client, endpoint, 25);
            var warm = sample();
            if (LINUX) require(warm.udp == 1, "Warm-up left sockets other than the silent sink");
            report("warm", client, 0, warm);
            if (sampled) awaitObservation("warm");
            else if (!LINUX) Thread.sleep(1500);
            for (int i = 1; i <= ATTEMPTS; i++) {
                timeout(client, endpoint, 25);
                require(client.peakUdpChannels() == 1, "Sequential retries overlapped channels");
                if (i % 50 == 0) {
                    var now = sample();
                    report("timeout", client, i, now);
                    if (LINUX) {
                        require(now.udp == warm.udp, "Idle UDP endpoint count drifted");
                        require(now.fds <= warm.fds + 4, "Descriptor count drifted");
                    }
                }
            }
            if (!LINUX) {
                // Compare like-for-like before the extra interruption workers start.
                report("retried", client, ATTEMPTS, sample());
                if (sampled) awaitObservation("retried");
                else Thread.sleep(2000);
            }
            interruptsAndLimit(client, endpoint, sink);
            var idle = LINUX ? awaitIdle(client, warm) : sample();
            report("idle", client, ATTEMPTS, idle);
            // External Windows Get-NetUDPEndpoint/HandleCount sampling must
            // happen before the transport is closed or the process exits.
            Thread.sleep(2500);
        }
        var closed = sample();
        if (LINUX) require(closed.udp == 0, "The fixture left an open UDP socket");
        System.out.println("Native relay leak checks passed, including the admission ceiling and interruption.");
    }
}
