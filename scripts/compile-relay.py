"""Build the private relay only. Never modify the upstream checkout or shared JARs."""
import argparse
from hashlib import sha256
from pathlib import Path
import subprocess
import tempfile

scripts = Path(__file__).resolve().parent
overlays = {
    "quic": (
        "agentspaces-transport-quic/src/main/java/ai/badmonkey/agentspaces/transport/quic/QuicTransport.java",
        "60d6c466253b11e1ca158aa350643fb36e0d17b68c631796a31aca636448811f",
    ),
    "tls": (
        "agentspaces-peering/src/main/java/ai/badmonkey/agentspaces/peering/transport/TlsTcpTransport.java",
        "25ea8e977b060457454f444ee1bf1465e89345d2c502cb6e9fb8969f21171167",
    ),
}


def compile_relay(upstream, output, classpath, javac, test):
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        raise SystemExit("Choose an empty class directory. Never compile over a running installation.")
    with tempfile.TemporaryDirectory(prefix="as-relay-") as stage:
        sources = [scripts / "java/NativeRelaySupervisor.java", scripts / "java/NativeTransportRelay.java"]
        for scheme, (source, expected) in overlays.items():
            original = (upstream / source).read_bytes().replace(b"\r\n", b"\n")
            if sha256(original).hexdigest() != expected:
                raise SystemExit(f"Unreviewed {scheme.upper()} source. Requalify the relay patch against this upstream first.")
            java = Path(stage) / Path(source).name
            java.write_bytes(original)
            patch = (scripts / f"java/relay-{scheme}.patch").read_bytes().replace(b"\r\n", b"\n")
            subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "--no-index", "--whitespace=error"],
                           cwd=stage, input=patch, check=True)
            sources.append(java)
        if test:
            sources.extend(sorted((scripts.parent / "test/java").glob("NativeRelay*Contract.java")))
        subprocess.run([javac, "--release", "21", "-encoding", "UTF-8", "-proc:none", "-cp", classpath,
                        "-d", str(output), *map(str, sources)], check=True)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--upstream", type=Path, required=True)
    cli.add_argument("--output", type=Path, required=True)
    cli.add_argument("--classpath", required=True)
    cli.add_argument("--javac", default="javac")
    cli.add_argument("--test", action="store_true")
    compile_relay(**vars(cli.parse_args()))
