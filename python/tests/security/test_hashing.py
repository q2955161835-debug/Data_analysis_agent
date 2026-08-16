from __future__ import annotations

from hashlib import sha256

from da_worker.security.hashing import sha256_bytes, sha256_file


def test_shared_sha256_helpers_hash_bytes_and_stream_files(tmp_path):
    payload = (b"data-analysis-agent\n" * 100_000) + b"tail"
    source = tmp_path / "source.bin"
    source.write_bytes(payload)
    expected = sha256(payload).hexdigest()

    assert sha256_bytes(payload) == expected
    assert sha256_file(source) == expected
