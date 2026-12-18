"""Read only the expected regular ZIP members into a fresh staging directory."""
import json
import stat
import sys
import zipfile
from pathlib import Path


def unique_keys(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError('Duplicate manifest key')
    return result


def unpack(archive, staging, *installer):
    limits = {'preview.json': 65536, 'SHA256SUMS': 1024}
    if installer:
        name, size = installer
        limits[name] = int(size)
    with zipfile.ZipFile(archive) as bundle:
        if sorted(bundle.namelist()) != sorted(limits):
            raise ValueError('Unexpected ZIP members')
        for name, limit in limits.items():
            entry = bundle.getinfo(name)
            if (entry.orig_filename != name or entry.flag_bits & 1
                    or entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                    or entry.external_attr & 0x410  # Windows directory or reparse point
                    or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG)
                    or not 0 < entry.file_size <= limit):
                raise ValueError('Unsafe ZIP member')
            # No archive path reaches the filesystem. Even the installer stays
            # non-executable by name until its hash and both manifests agree.
            target = Path(staging) / ('payload' if name.endswith('.exe') else name)
            with bundle.open(entry) as src, target.open('xb') as out:
                written = 0
                while block := src.read(1024 * 1024):
                    written += len(block)
                    if written > limit:
                        raise ValueError('Oversized ZIP member')
                    out.write(block)
                if written != entry.file_size:
                    raise ValueError('Truncated ZIP member')
            if name == 'preview.json':
                json.loads(target.read_bytes().decode('utf-8'), object_pairs_hook=unique_keys)


if __name__ == '__main__':
    unpack(*sys.argv[1:])
