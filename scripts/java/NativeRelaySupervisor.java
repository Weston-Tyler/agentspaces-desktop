/** Keep an explicitly supervised relay tied to the launcher that created it.
 * Direct Java launches (including systemd ExecStart) retain native service ownership.
 * No process is ever looked up by a stored PID, signalled or terminated here.
 */
final class NativeRelaySupervisor {
    private static final String PARENT = "agentspaces.relay.parentPid";
    private final ProcessHandle parent;
    private volatile boolean lost;

    private NativeRelaySupervisor(ProcessHandle parent) {
        this.parent = parent;
    }

    static NativeRelaySupervisor current() {
        String expected = System.getProperty(PARENT);
        if (expected == null) return new NativeRelaySupervisor(null);
        // Bind to the actual direct parent, including its process creation identity.
        // Missing or mismatched launcher metadata must never mean unmanaged mode.
        ProcessHandle launcher = ProcessHandle.current().parent()
            .filter(p -> Long.toString(p.pid()).equals(expected) && p.isAlive())
            .orElseThrow(() -> new IllegalStateException("Relay launcher missing or changed"));
        return new NativeRelaySupervisor(launcher);
    }

    boolean alive() {
        if (parent == null) return true;
        if (!lost && (!parent.isAlive() || ProcessHandle.current().parent().filter(parent::equals).isEmpty())) {
            lost = true;
        }
        return !lost;
    }
}
