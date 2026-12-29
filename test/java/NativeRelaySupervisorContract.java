import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

/** A real three-process handover with no relay credentials, peers or native conversations. */
public final class NativeRelaySupervisorContract {
    private static final String PARENT = "agentspaces.relay.parentPid";

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    private static Process start(String mode, Path root, boolean supervised) throws IOException {
        var args = new ArrayList<>(List.of(
            Path.of(System.getProperty("java.home"), "bin", "java").toString(), "-Xmx32m", "-XX:ActiveProcessorCount=2"));
        if (supervised) args.add("-D" + PARENT + "=" + ProcessHandle.current().pid());
        args.addAll(List.of("-cp", System.getProperty("java.class.path"),
            NativeRelaySupervisorContract.class.getName(), mode, root.toString()));
        return new ProcessBuilder(args).redirectOutput(ProcessBuilder.Redirect.DISCARD)
            .redirectError(ProcessBuilder.Redirect.INHERIT).start();
    }

    private static void await(Path marker) throws InterruptedException {
        long start = System.nanoTime();
        while (!Files.exists(marker)) {
            check(System.nanoTime() - start < TimeUnit.SECONDS.toNanos(15), "Timed out waiting for " + marker.getFileName());
            Thread.sleep(25);
        }
    }

    public static void main(String[] args) throws Exception {
        if (args.length > 0) {
            Path dir = Path.of(args[1]);
            if (args[0].equals("launcher")) {
                var child = start("watch", dir, true);
                await(dir.resolve("bound"));
                check(child.isAlive(), "supervised process refused its genuine parent");
                // Exit as an interrupted launcher would, without signaling its child.
                return;
            }
            var guard = NativeRelaySupervisor.current();
            check(guard.alive(), "genuine parent failed validation");
            Path bound = dir.resolve("bound");
            Files.createFile(bound);
            long start = System.nanoTime();
            while (guard.alive()) {
                check(System.nanoTime() - start < TimeUnit.SECONDS.toNanos(15), "stale launcher accepted");
                Thread.sleep(25);
            }
            check(!guard.alive(), "exit must remain terminal");
            Files.createFile(dir.resolve("draining"));
            return;
        }

        String saved = System.clearProperty(PARENT);
        try {
            check(NativeRelaySupervisor.current().alive(), "direct Java/systemd launch must remain supported");
            for (String bad : List.of("", "unknown", "0", "-1", " 123", Long.toString(ProcessHandle.current().pid()))) {
                System.setProperty(PARENT, bad);
                boolean refused = false;
                try { NativeRelaySupervisor.current(); }
                catch (IllegalStateException e) { refused = true; }
                check(refused, "accepted malformed or unrelated launcher");
            }
        } finally {
            if (saved == null) System.clearProperty(PARENT);
            else System.setProperty(PARENT, saved);
        }

        Path dir = Files.createTempDirectory("relay parent lifecycle ");
        try {
            var launcher = start("launcher", dir, false);
            try {
                check(launcher.waitFor(20, TimeUnit.SECONDS) && launcher.exitValue() == 0,
                    "test launcher failed before its child bound");
                await(dir.resolve("draining"));
            } finally {
                // Only our exact test process, never any PID from a file or another service.
                if (launcher.isAlive()) launcher.destroyForcibly().waitFor(5, TimeUnit.SECONDS);
            }
        } finally {
            Files.deleteIfExists(dir.resolve("draining"));
            Files.deleteIfExists(dir.resolve("bound"));
            Files.deleteIfExists(dir);
        }
        System.out.println("Relay supervisor contracts passed: direct launch, parent validation, lost parent, no reattachment");
    }
}
