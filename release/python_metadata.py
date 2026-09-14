"""Read installed metadata for every locked Python distribution, without credentials."""
import hashlib
import importlib.metadata as metadata
import json
import pathlib
import sys
import tomllib

root = pathlib.Path(sys.argv[1])
lock = tomllib.loads((root / "python/pylock.toml").read_text(encoding="utf-8"))
components = []
requirements = []
for package in lock["packages"]:
    if package["name"] == "data-analysis-worker" and "directory" in package:
        continue
    name, version = package["name"], package["version"]
    dist = metadata.distribution(name)
    if dist.version != version:
        raise ValueError(f"PYTHON_LOCK_MISMATCH: {name}")
    info = dist.metadata
    license_value = info.get("License-Expression") or info.get("License")
    if not license_value or license_value.strip().upper() in ("UNKNOWN", "UNLICENSED"):
        classifiers = [entry.split(" :: ")[-1] for entry in info.get_all("Classifier", []) if entry.startswith("License ::") and "OSI Approved" != entry.split(" :: ")[-1]]
        license_value = " AND ".join(classifiers)
    if not license_value:
        raise ValueError(f"LICENSE_UNKNOWN: pypi/{name}@{version}")
    license_files = []
    for file in dist.files or []:
        if ".dist-info/" in str(file).replace("\\", "/") and any(part in file.name.lower() for part in ("license", "copying", "notice")):
            full = dist.locate_file(file)
            if full.is_file():
                license_files.append({"name": file.name, "text": full.read_text(encoding="utf-8", errors="replace")})
    hashes = sorted({wheel["hashes"]["sha256"] for wheel in package.get("wheels", [])} | {item["hashes"]["sha256"] for item in [package.get("sdist")] if item})
    if not hashes:
        raise ValueError(f"PYTHON_LOCK_HASH_MISSING: {name}")
    requirements.append(name + "==" + version + " " + " ".join("--hash=sha256:" + value for value in hashes))
    components.append({"type": "library", "name": name, "version": version, "purl": f"pkg:pypi/{name}@{version}", "bom-ref": f"pkg:pypi/{name}@{version}", "licenses": [{"license": {"name": license_value.splitlines()[0]}}], "hashes": [{"alg": "SHA-256", "content": value} for value in hashes], "licenseText": license_value, "licenseFiles": license_files})
print(json.dumps({"components": components, "requirements": "\n".join(requirements) + "\n", "python": sys.version.split()[0]}, ensure_ascii=True))
