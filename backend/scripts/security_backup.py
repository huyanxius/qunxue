"""Run from the installed backend environment; keys are read from a separate file."""

import argparse
from pathlib import Path

from qunxue_api.adapters.encrypted_backup import create_backup, restore_backup


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["backup", "restore"])
    parser.add_argument("--key-file", required=True, type=Path)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--database", action="append", default=[], help="alias=path")
    parser.add_argument("--destination", type=Path)
    args = parser.parse_args()
    key = args.key_file.read_bytes()
    if args.mode == "backup":
        values = dict(value.split("=", 1) for value in args.database)
        create_backup({k: Path(v) for k, v in values.items()}, args.archive, key)
    else:
        if args.destination is None:
            parser.error("restore requires a new --destination")
        restore_backup(args.archive, args.destination, key)
    print("Completed offline operation; no production database activated.")


if __name__ == "__main__":
    main()
