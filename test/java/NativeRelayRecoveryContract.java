import java.net.*;
import java.io.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import ai.badmonkey.agentspaces.identity.PeerIdentity;
import ai.badmonkey.agentspaces.transport.quic.QuicTransport;

/** No production service, credentials or network path. */
public final class NativeRelayRecoveryContract {
    static void check(boolean ok, String why) { if (!ok) throw new AssertionError(why); }
    static void drainHandoff(ai.badmonkey.agentspaces.common.id.PeerId a,
                             ai.badmonkey.agentspaces.common.id.PeerId b) throws Exception {
        var loop = InetAddress.getByName("127.0.0.1");
        try (var left = new NativeTransportRelay(a,b,false);
             var right = new NativeTransportRelay(b,a,true);
             var service = new ServerSocket(0,1,loop); var backup = new ServerSocket(0,1,loop)) {
            service.setSoTimeout(4000); backup.setSoTimeout(4000);
            right.target("chat",service.getLocalPort());
            var x=new NativeRelayContract.Wire(b);var y=new NativeRelayContract.Wire(a);
            x.other=y; y.other=x;
            check(left.attach(x,"quic") && right.attach(y,"quic"),"fixture pair");
            int port=left.forward(0,"chat",new NativeTransportRelay.Fallback("127.0.0.1",backup.getLocalPort(),null));
            try (var busy=new Socket(loop,port);var handler=service.accept()) {
                busy.setSoTimeout(4000);handler.setSoTimeout(4000);
                busy.getOutputStream().write(17);
                check(handler.getInputStream().read()==17,"busy admission");
                right.drain();
                for(int i=0;i<100 && Boolean.TRUE.equals(left.health().get("connected"));i++) Thread.sleep(20);
                check(Boolean.FALSE.equals(left.health().get("connected")) &&
                      Boolean.TRUE.equals(left.health().get("peerDraining")),
                      "standby controller still sees the retiring peer as ready");
                check(!left.draining && !left.idle() && !right.idle(),"peer drain changed local admission or lost a stream");
                handler.getOutputStream().write(19);
                check(busy.getInputStream().read()==19,"drain interrupted established traffic");
                try(var fresh=new Socket(loop,port);var standby=backup.accept()){
                    standby.setSoTimeout(4000);
                    fresh.getOutputStream().write(23);
                    check(standby.getInputStream().read()==23,"new connection missed fallback");
                }
                check(!left.connectOnce(0,()->{throw new AssertionError("redial during drain");},null),"overlap");
                busy.shutdownOutput();handler.shutdownOutput();
            }
            for(int i=0;i<100 && !(left.idle() && right.idle());i++) Thread.sleep(20);
            check(left.idle() && right.idle(),"last stream did not drain");
            right.close();
            var u=new NativeRelayContract.Wire(b); var v=new NativeRelayContract.Wire(a);
            u.other=v;v.other=u;
            check(left.attach(u,"quic") && Boolean.TRUE.equals(left.health().get("connected"))
                    && Boolean.FALSE.equals(left.health().get("peerDraining")),"drain leaked into replacement");
        }
    }

    public static void main(String[] args) throws Exception {
        for (int failure = 1; failure <= 500; failure++) {
            long upper = 1000L << Math.min(failure - 1, 6);
            upper = Math.min(60_000, upper);
            long delay = NativeTransportRelay.backoff(failure, ThreadLocalRandom.current());
            check(delay >= upper/2 && delay <= upper, "out of bounds backoff");
        }
        check(NativeTransportRelay.backoff(500, new java.util.Random(1)) !=
                NativeTransportRelay.backoff(500, new java.util.Random(2)), "retry jitter missing");
        var a = PeerIdentity.generate().peerId();
        var b = PeerIdentity.generate().peerId();
        drainHandoff(a,b);
        try (var r = new NativeTransportRelay(a,b,true); var q = new QuicTransport()) {
            var tls = new AtomicInteger();
            var attempts = new AtomicInteger();
            var state = new AtomicInteger(0);
            for (int i=0;i<300;i++) {
                boolean online = r.connectOnce(state.get(), () -> {
                    attempts.incrementAndGet();
                    throw new SocketTimeoutException();
                }, () -> { tls.incrementAndGet(); throw new IOException(); });
                check(!online, "spurious success");
            }
            check(attempts.get()==300 && tls.get()==300, "failed path did not try both transports");
            // Simulate a channel whose previous close has not been confirmed.
            check(!r.connectOnce(1, () -> {throw new AssertionError("leaking retry");},
                () -> { tls.incrementAndGet(); throw new IOException(); }), "false positive");
            check(tls.get()==301 && r.udpAlarm, "watchdog blocked fallback or missed outstanding channel");
            r.watchUdp(q);
            check(!r.udpAlarm && r.health().containsKey("udpLimit"), "watchdog did not recover");
            var wrong=new NativeRelayContract.Wire(a);
            var correct=new NativeRelayContract.Wire(b);
            check(r.connectOnce(0, () -> wrong, () -> correct) && wrong.ended, "unattested peer or fallback");
            check(!r.connectOnce(0, () -> {throw new AssertionError("replaced active link");},null),
                    "replaced active link");
            check(Boolean.TRUE.equals(r.health().get("connected")), "healthy connection unavailable");
            r.drain();
            check(Boolean.FALSE.equals(r.health().get("connected")) &&
                "unavailable".equals(r.health().get("scheme")), "draining relay still advertising readiness");
            check(r.idle() && !correct.ended, "drain closed a live byte carrier");
            var extra=new NativeRelayContract.Wire(b);
            check(!r.attach(extra,"tls") && extra.ended, "admitted during shutdown");
            r.close();
            check(correct.ended,"current connection survived shutdown");
        }
        // A parent disappearing must close admission, but cannot cut a live fallback stream.
        try (var r = new NativeTransportRelay(a,b,true);
             var sink = new ServerSocket(0,1,InetAddress.getByName("127.0.0.1"))) {
            sink.setSoTimeout(4000);
            int port=r.forward(0,"test",new NativeTransportRelay.Fallback("127.0.0.1",sink.getLocalPort(),null));
            try (var client=new Socket("127.0.0.1",port);var peer=sink.accept()) {
                peer.setSoTimeout(4000);
                check(!r.idle(),"accepted fallback missing from drain");
                r.drain();
                client.getOutputStream().write(78);
                check(peer.getInputStream().read()==78,"fallback interrupted");
                client.shutdownOutput();peer.shutdownOutput();
            }
            for(int i=0;i<100 && !r.idle();i++) Thread.sleep(30);
            check(r.idle(),"finished fallback pinned the drained instance");
        }
        System.out.println("PASS retry growth, jitter, 300 fallback cycles, watchdog, admission and drain.");
    }
}
