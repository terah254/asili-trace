"""The compliance agent's Ed25519 key (SPEC section 7.6). It signs every verdict, so anyone with
the public key can check that a verdict came from the agent and wasn't changed."""

from __future__ import annotations

import base64
import binascii
import hashlib
from dataclasses import dataclass
from typing import Any

import rfc8785
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey


def canonical(value: Any) -> bytes:
    """RFC 8785 (JCS) bytes, the same as `canonicalJson` in packages/shared."""
    return rfc8785.dumps(value)


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@dataclass(frozen=True)
class AgentKey:
    private: Ed25519PrivateKey

    @staticmethod
    def from_base64(value: str) -> AgentKey:
        """AGENT_SIGNING_KEY: the 32-byte Ed25519 private key (its seed), base64-encoded."""
        try:
            raw = base64.b64decode(value.strip(), validate=True)
        except binascii.Error as error:
            raise ValueError("AGENT_SIGNING_KEY isn't valid base64") from error
        if len(raw) != 32:
            raise ValueError("AGENT_SIGNING_KEY must be 32 bytes, base64-encoded")
        return AgentKey(Ed25519PrivateKey.from_private_bytes(raw))

    @staticmethod
    def generate() -> AgentKey:
        return AgentKey(Ed25519PrivateKey.generate())

    def private_base64(self) -> str:
        return base64.b64encode(self.private.private_bytes_raw()).decode("ascii")

    def public_base64(self) -> str:
        return base64.b64encode(self.private.public_key().public_bytes_raw()).decode("ascii")

    def sign(self, verdict: dict[str, Any]) -> tuple[str, str]:
        """The verdict's SHA-256 hash (hex) and the signature (base64) of its canonical bytes."""
        data = canonical(verdict)
        signature = base64.b64encode(self.private.sign(data)).decode("ascii")
        return sha256_hex(data), signature


def verify(verdict: dict[str, Any], signature: str, public_key: str) -> bool:
    """True if `signature` (base64) is the agent's signature of the verdict's canonical bytes."""
    try:
        key = Ed25519PublicKey.from_public_bytes(base64.b64decode(public_key, validate=True))
        key.verify(base64.b64decode(signature, validate=True), canonical(verdict))
    except (InvalidSignature, ValueError, binascii.Error):
        return False
    return True
