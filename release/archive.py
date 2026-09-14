"""Deterministic archive I/O for release tooling (stdlib only)."""
import base64
import gzip
import io
import json
import pathlib
import sys
import tarfile
import time
import zipfile


def main():
    action, source, target = sys.argv[1:4]
    epoch = int(sys.argv[4]) if len(sys.argv) > 4 else 315532800
    if action == "normalize-tar":
        with tarfile.open(source, "r:gz") as archive:
            records = [(item.name, archive.extractfile(item).read(), item.mode) for item in archive if item.isfile()]
        with open(target, "wb") as output:
            with gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=epoch) as compressed:
                with tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as archive:
                    for name, data, mode in sorted(records):
                        item = tarfile.TarInfo(name)
                        item.size, item.mode, item.mtime = len(data), (0o755 if mode & 0o111 else 0o644), epoch
                        archive.addfile(item, io.BytesIO(data))
    elif action == "zip":
        root = pathlib.Path(source)
        with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            for file in sorted(root.rglob("*")):
                if file.is_file():
                    item = zipfile.ZipInfo(file.relative_to(root).as_posix(), time.gmtime(max(epoch, 315532800))[:6])
                    item.compress_type, item.external_attr, item.create_system = zipfile.ZIP_DEFLATED, 0o100644 << 16, 3
                    archive.writestr(item, file.read_bytes())
    elif action == "inspect":
        records = []
        if source.endswith(".tgz"):
            with tarfile.open(source, "r:gz") as archive:
                for item in archive:
                    if not item.isdir():
                        if not item.isfile():
                            raise ValueError("PACKAGE_UNSAFE_LINK")
                        records.append((item.name, archive.extractfile(item).read()))
        else:
            with zipfile.ZipFile(source) as archive:
                for item in archive.infolist():
                    if not item.is_dir():
                        if (item.external_attr >> 16) & 0o170000 == 0o120000:
                            raise ValueError("PACKAGE_UNSAFE_LINK")
                        records.append((item.filename, archive.read(item)))
        # Verification needs content only for first-party runtime, metadata and licenses.
        result = []
        for name, data in records:
            third_party = "/node_modules/" in name and "/@data-analysis-agent/" not in name
            result.append({"path": name, "size": len(data), "content": base64.b64encode(data).decode() if not third_party else None})
        pathlib.Path(target).write_text(json.dumps(result), encoding="utf-8")
    else:
        raise ValueError("Unknown archive action")


if __name__ == "__main__":
    main()
