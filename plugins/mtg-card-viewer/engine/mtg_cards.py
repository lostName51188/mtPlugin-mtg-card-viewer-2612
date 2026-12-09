#!/usr/bin/env python3
import sys

if __name__ == "__main__":
    sys.dont_write_bytecode = True
    from card_vault.cli import main

    sys.exit(main())
