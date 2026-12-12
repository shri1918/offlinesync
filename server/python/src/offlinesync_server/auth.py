"""Authentication and authorization interfaces and built-in implementations (docs/architecture/07).

The server never trusts the client: every request is authenticated, and every scope it touches is
authorized, on every request. Developers plug in their own identity provider (any OIDC/JWT issuer, a
trusted reverse proxy, or custom code) and their own permission rules.
"""

from __future__ import annotations

import fnmatch
import importlib
import ipaddress
import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal, Protocol

import jwt

from .conflicts import StoredRecord
from .protocol import Operation

ScopeAccess = Literal["none", "read", "readwrite"]


@dataclass(frozen=True)
class Principal:
    subject: str
    claims: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class RequestInfo:
    headers: Mapping[str, str]
    client_host: str | None


class AuthError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class Authenticator(Protocol):
    def authenticate(self, request: RequestInfo) -> Principal: ...


class Authorizer(Protocol):
    def scope_access(self, principal: Principal, scope: str) -> ScopeAccess: ...

    def authorize_write(
        self, principal: Principal, op: Operation, current: StoredRecord | None
    ) -> str | None:
        """Return a reason to reject the write, or None to allow it."""
        ...


def _bearer(request: RequestInfo) -> str:
    value = request.headers.get("authorization", "")
    if not value.lower().startswith("bearer ") or len(value) <= 7:
        raise AuthError("UNAUTHENTICATED", "Missing bearer token")
    return value[7:].strip()


class JwtAuthenticator:
    """Validates JWTs from any OIDC provider (via JWKS URL) or with a configured key.

    Options: jwks_url | public_key (PEM) | public_key_file | secret_env (name of the environment variable
    holding an HS256 secret) | secret (HS256 inline; prefer secret_env so the secret stays out of the
    config file), issuer, audience, algorithms, leeway_seconds (default 30), subject_claim (default "sub").
    """

    ASYMMETRIC = ("RS256", "RS384", "RS512", "PS256", "ES256", "ES384", "EdDSA")

    def __init__(self, options: Mapping[str, Any], env: Mapping[str, str] | None = None) -> None:
        if "secret_env" in options:
            name = str(options["secret_env"])
            value = (os.environ if env is None else env).get(name)
            if not value:
                raise ValueError(f"jwt secret_env: environment variable {name} is not set")
            options = {**{k: v for k, v in options.items() if k != "secret_env"}, "secret": value}
        self.issuer: str | None = options.get("issuer")
        self.audience: str | None = options.get("audience")
        self.leeway = float(options.get("leeway_seconds", 30))
        self.subject_claim = str(options.get("subject_claim", "sub"))
        self._jwks: jwt.PyJWKClient | None = None
        self._key: Any = None
        if "jwks_url" in options:
            url = str(options["jwks_url"])
            if not url.startswith("https://") and not options.get("allow_insecure_jwks", False):
                raise ValueError("jwks_url must use https")
            self._jwks = jwt.PyJWKClient(url, cache_keys=True, lifespan=600)
            default_algs: tuple[str, ...] = self.ASYMMETRIC
        elif "public_key" in options or "public_key_file" in options:
            pem = options.get("public_key") or Path(str(options["public_key_file"])).read_text()
            self._key = pem
            default_algs = self.ASYMMETRIC
        elif "secret" in options:
            secret = str(options["secret"])
            if len(secret) < 32:
                raise ValueError("HS256 secret must be at least 32 characters")
            self._key = secret
            default_algs = ("HS256",)
        else:
            raise ValueError("jwt auth needs jwks_url, public_key, public_key_file or secret")
        algs = tuple(options.get("algorithms", default_algs))
        if "none" in (a.lower() for a in algs):
            raise ValueError("algorithm 'none' is not allowed")
        if self._key is not None and "secret" not in options and any(a.startswith("HS") for a in algs):
            raise ValueError("HS* algorithms cannot be used with a public key")
        self.algorithms = list(algs)
        if self.audience is None:
            raise ValueError("jwt auth requires an audience")

    def authenticate(self, request: RequestInfo) -> Principal:
        token = _bearer(request)
        try:
            key = self._jwks.get_signing_key_from_jwt(token).key if self._jwks else self._key
            claims = jwt.decode(
                token,
                key=key,
                algorithms=self.algorithms,
                audience=self.audience,
                issuer=self.issuer,
                leeway=self.leeway,
                options={"require": ["exp", self.subject_claim]},
            )
        except jwt.ExpiredSignatureError as exc:
            raise AuthError("TOKEN_EXPIRED", "Token has expired") from exc
        except (jwt.PyJWTError, ValueError) as exc:
            raise AuthError("UNAUTHENTICATED", "Invalid token") from exc
        subject = claims.get(self.subject_claim)
        if not isinstance(subject, str) or not subject:
            raise AuthError("UNAUTHENTICATED", "Token has no subject")
        return Principal(subject=subject, claims=claims)


class TrustedHeaderAuthenticator:
    """Trusts a user header set by an authenticating reverse proxy, only from configured proxy addresses."""

    def __init__(self, options: Mapping[str, Any]) -> None:
        self.header = str(options.get("header", "x-forwarded-user")).lower()
        proxies = options.get("trusted_proxies")
        if not proxies:
            raise ValueError("trusted-header auth requires trusted_proxies (CIDR list)")
        self.networks = [ipaddress.ip_network(p) for p in proxies]

    def authenticate(self, request: RequestInfo) -> Principal:
        host = request.client_host
        try:
            addr = ipaddress.ip_address(host or "")
        except ValueError as exc:
            raise AuthError("UNAUTHENTICATED", "Untrusted client") from exc
        if not any(addr in n for n in self.networks):
            raise AuthError("UNAUTHENTICATED", "Untrusted client")
        user = request.headers.get(self.header)
        if not user:
            raise AuthError("UNAUTHENTICATED", "Missing user header")
        return Principal(subject=user)


class DevAuthenticator:
    """DEVELOPMENT ONLY: the bearer token is the user name. Refused outside OFFLINESYNC_ENV=development."""

    def authenticate(self, request: RequestInfo) -> Principal:
        return Principal(subject=_bearer(request))


class StaticAuthorizer:
    """Grants from configuration: grants = { "<principal or glob>" = { "<scope or glob>" = "read|readwrite" } }."""

    def __init__(self, options: Mapping[str, Any]) -> None:
        grants = options.get("grants", {})
        if not isinstance(grants, Mapping):
            raise ValueError("static authorization needs a grants table")
        self.grants: list[tuple[str, str, ScopeAccess]] = []
        for who, scopes in grants.items():
            for scope, access in dict(scopes).items():
                if access not in ("none", "read", "readwrite"):
                    raise ValueError(f"invalid access {access!r} for {who}/{scope}")
                self.grants.append((str(who), str(scope), access))

    def scope_access(self, principal: Principal, scope: str) -> ScopeAccess:
        best: ScopeAccess = "none"
        for who, pattern, access in self.grants:
            matches = fnmatch.fnmatchcase(principal.subject, who) and fnmatch.fnmatchcase(scope, pattern)
            if matches and (access == "readwrite" or (access == "read" and best == "none")):
                best = access
        return best

    def authorize_write(
        self, principal: Principal, op: Operation, current: StoredRecord | None
    ) -> str | None:
        return None


class ClaimsAuthorizer:
    """Scopes from a token claim: a list (read+write on each) or an object {scope: "read"|"readwrite"}."""

    def __init__(self, options: Mapping[str, Any]) -> None:
        self.claim = str(options.get("claim", "offlinesync_scopes"))

    def scope_access(self, principal: Principal, scope: str) -> ScopeAccess:
        value = principal.claims.get(self.claim)
        if isinstance(value, list):
            return "readwrite" if scope in value else "none"
        if isinstance(value, Mapping):
            access = value.get(scope)
            return access if access in ("read", "readwrite") else "none"
        return "none"

    def authorize_write(
        self, principal: Principal, op: Operation, current: StoredRecord | None
    ) -> str | None:
        return None


class AllowAllAuthorizer:
    """DEVELOPMENT ONLY."""

    def scope_access(self, principal: Principal, scope: str) -> ScopeAccess:
        return "readwrite"

    def authorize_write(
        self, principal: Principal, op: Operation, current: StoredRecord | None
    ) -> str | None:
        return None


def _load_factory(path: str) -> Any:
    module_name, _, attr = path.partition(":")
    if not module_name or not attr:
        raise ValueError(f"factory must be 'module:callable', got {path!r}")
    return getattr(importlib.import_module(module_name), attr)


def build_authenticator(kind: str, options: Mapping[str, Any]) -> Authenticator:
    if kind == "jwt":
        return JwtAuthenticator(options)
    if kind == "trusted-header":
        return TrustedHeaderAuthenticator(options)
    if kind == "dev":
        return DevAuthenticator()
    if kind == "custom":
        return _load_factory(str(options["factory"]))(options)  # type: ignore[no-any-return]
    raise ValueError(f"unknown auth type {kind}")


def build_authorizer(kind: str, options: Mapping[str, Any]) -> Authorizer:
    if kind == "static":
        return StaticAuthorizer(options)
    if kind == "claims":
        return ClaimsAuthorizer(options)
    if kind == "allow-all":
        return AllowAllAuthorizer()
    if kind == "custom":
        return _load_factory(str(options["factory"]))(options)  # type: ignore[no-any-return]
    raise ValueError(f"unknown authorization type {kind}")
