import ai.badmonkey.agentspaces.api.spi.TransportConnection;
import ai.badmonkey.agentspaces.identity.PeerIdentity;
import ai.badmonkey.agentspaces.peering.transport.TlsTcpTransport;
import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.util.Arrays;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;

/** Real TLS handshakes, disposable credentials, IPv4 loopback only. */
public final class NativeRelayTlsContract {
    static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    static void checkRetired(Socket socket) throws IOException {
        socket.setSoTimeout(3000);
        try {
            // The peer may have sent a ClientHello and a final TLS alert.
            check(socket.getInputStream().readNBytes(65536).length < 65536, "Unexpected handshake traffic");
        } catch (SocketException reset) {
            // A reset also demonstrates that the other end closed.
        }
    }

    public static void main(String[] args) throws Exception {
        var loopback = InetAddress.getByName("127.0.0.1");
        var clientId = PeerIdentity.generate();
        var serverId = PeerIdentity.generate();
        var client = new TlsTcpTransport(clientId);
        var server = new TlsTcpTransport(serverId);
        int port;
        try (var probe = new ServerSocket(0, 1, loopback)) {
            port = probe.getLocalPort();
        }
        String address = "127.0.0.1:" + port;
        var accepted = new ArrayBlockingQueue<TransportConnection>(1);
        try (var listener = server.listen(address, accepted::add);
             var sink = new ServerSocket(0, 1, loopback);
             var silentClient = new Socket(loopback, port)) {
            sink.setSoTimeout(5000);
            var timedOut = new FutureTask<Boolean>(() -> {
                try (var unexpected = client.dial("127.0.0.1:" + sink.getLocalPort())) {
                    throw new AssertionError("Silent server completed TLS");
                } catch (SocketTimeoutException expected) {
                    return true;
                }
            });
            Thread.startVirtualThread(timedOut);
            try (var silentServer = sink.accept()) {
                check(timedOut.get(10, TimeUnit.SECONDS), "TLS dial failed to time out");
                checkRetired(silentServer);
                checkRetired(silentClient);
                check(accepted.isEmpty(), "Silent client reached the handoff");
            }

            try (var outbound = client.dial(address);
                 var inbound = accepted.poll(5, TimeUnit.SECONDS)) {
                check(inbound != null, "Listener stopped accepting after timeout");
                check(outbound.attestedPeer().orElseThrow().equals(serverId.peerId()), "Wrong server");
                check(inbound.attestedPeer().orElseThrow().equals(clientId.peerId()), "Wrong client");
                var replies = new ArrayBlockingQueue<byte[]>(1);
                var requests = new ArrayBlockingQueue<byte[]>(1);
                outbound.onReceive(replies::add);
                inbound.onReceive(requests::add);
                // Both frame readers must survive beyond the five-second handshake limit.
                Thread.sleep(5600);
                outbound.send(new byte[]{17});
                check(Arrays.equals(requests.poll(3, TimeUnit.SECONDS), new byte[]{17}), "Server lost idle link");
                inbound.send(new byte[]{23});
                check(Arrays.equals(replies.poll(3, TimeUnit.SECONDS), new byte[]{23}), "Client lost idle link");
            }
        }
        System.out.println("PASS silent TLS peers retired, attested retry and bidirectional idle frames.");
    }
}
