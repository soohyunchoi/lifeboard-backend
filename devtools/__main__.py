"""Command-line entry point: ``python -m devtools <command>``."""

from __future__ import annotations

import argparse
import json
import logging
from pathlib import Path

from devtools.environment import DEFAULT_LOCAL_ROOT, configure_local_env


def main() -> None:
    parser = argparse.ArgumentParser(prog="devtools", description=__doc__)
    parser.add_argument(
        "--root", type=Path, default=DEFAULT_LOCAL_ROOT, help="local store directory"
    )
    parser.add_argument("-v", "--verbose", action="store_true", help="debug logging")
    commands = parser.add_subparsers(dest="command", required=True)

    run = commands.add_parser("run", help="invoke one function once")
    run.add_argument("function", help="function name, e.g. render or subway")
    run.add_argument("--event", type=Path, help="JSON file passed as the Lambda event")

    commands.add_parser("seed", help="write fixture payloads into the local store")

    serve = commands.add_parser("serve", help="run the dev loop and frame server")
    serve.add_argument("--port", type=int, default=8787)
    serve.add_argument(
        "--fixtures", action="store_true", help="render fixture data only; no network"
    )
    serve.add_argument(
        "--speed", type=float, default=1.0, help="divide schedule intervals by this factor"
    )

    args = parser.parse_args()
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
        datefmt="%H:%M:%S",
    )
    root = configure_local_env(args.root.resolve())

    # Imported after configure_local_env, which puts the Lambda code on sys.path.
    from devtools.fixtures import seed
    from devtools.functions import invoke

    match args.command:
        case "run":
            event = json.loads(args.event.read_text()) if args.event else {}
            result = invoke(args.function, event)
            print(json.dumps(result, indent=2, default=str))
            if args.function == "render":
                for path in sorted((root / "display").rglob("*.*")):
                    print(path)
        case "seed":
            print("seeded:", ", ".join(seed(root)) or "nothing")
        case "serve":
            from devtools.serve import serve as run_serve

            if args.speed <= 0:
                parser.error("--speed must be positive")
            run_serve(store_root=root, port=args.port, fixtures=args.fixtures, speed=args.speed)


if __name__ == "__main__":
    main()
